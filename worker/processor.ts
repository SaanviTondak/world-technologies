import { processDiscovery } from '../lib/discovery';
import { executeTool } from '../lib/tools';
import { supervise, autopilotGuard, caseFor, policy } from '../lib/autopilot';
import { sql, tenant, get, list, insert, patch, lockOrg } from '../lib/db';
import { type Context, type Entity } from '../lib/types';
import {
  settings,
  eligibility,
  isSuppressed,
  applyCallEvent,
  assertMessageAllowed,
} from '../lib/domain';
import { mode, assertDestination } from '../lib/config';
import { placeCall, sendEmail, sendSms, bookCalendar, reconcileCall, vapi } from '../lib/providers';
import { nextWindow, inWindow } from '../lib/scheduling';
export async function tick() {
  await sql`update jobs set state='ambiguous',error='Worker lease expired. Reconcile provider acceptance before any retry.',updated_at=now() where state='leased' and lease_until<now()`;
  await sql`update discovery_runs r set data=r.data||'{"status":"Reconciliation required"}'::jsonb where r.data->>'status'='Running' and exists(select 1 from jobs j where j.org_id=r.org_id and j.payload->>'runId'=r.id::text and j.kind like 'discover-%' and j.state='ambiguous')`;
  const job = await sql.begin(async (tx) => {
    const [j] =
      await tx`select * from jobs where state='queued' and run_at<=now() order by run_at for update skip locked limit 1`;
    if (!j) return null;
    await tx`update jobs set state='leased',attempts=attempts+1,lease_until=now()+interval '5 minutes',updated_at=now() where id=${j.id}`;
    return j;
  });
  if (!job) return false;
  const ctx: Context = {
    orgId: job.org_id,
    userId: '10000000-0000-4000-8000-000000000003',
    role: 'admin',
  };
  if (job.kind.startsWith('discover-')) {
    await processDiscovery(ctx, job);
    return true;
  }
  let dispatched = false;
  let preparedCall: Entity | undefined;
  let deferred = false;
  try {
    // Preparation commits a server-owned call identity and budget reservation BEFORE any provider request.
    await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      const s = (await settings(tx)).data;
      const [org] = await tx`select * from organisations where id=${ctx.orgId}`;
      if (!org || org.mode !== mode())
        throw new Error('Organisation mode does not match process mode');
      if (job.kind === 'supervise') {
        await supervise(tx, job.contact_id, job.payload);
        await tx`update jobs set state='succeeded',lease_until=null where org_id=${ctx.orgId} and id=${job.id}`;
        deferred = true;
        return;
      }
      if (job.payload.autopilot && (await policy(tx))?.enabled === false) {
        await tx`update jobs set state='queued',run_at=now()+interval '60 seconds',lease_until=null,error='Agent paused' where id=${job.id} and org_id=${ctx.orgId}`;
        deferred = true;
        return;
      }
      await autopilotGuard(tx, job.payload, job.contact_id);
      if (job.kind === 'send') {
        const m = await get(tx, 'messages', job.payload.messageId);
        const target = await assertMessageAllowed(tx, m);
        if (mode() !== 'demo')
          assertDestination(m.data.channel === 'email' ? target.data.email : target.data.phone);
        const prior = (await list(tx, 'usage')).find((x) => x.data.messageId === m.id);
        if (prior?.data.reservedUsd > 0) return;
        const reserve =
          m.data.channel === 'sms' ? (s.estimatedSmsUsd ?? 0.1) : (s.estimatedEmailUsd ?? 0.002);
        const total = (await list(tx, 'usage')).reduce(
          (n, x) => n + Number(x.data.actualUsd ?? x.data.reservedUsd ?? 0),
          0,
        );
        if (total + reserve > s.budgetUsd) throw new Error('USD spend cap exceeded');
        if (prior) await patch(tx, 'usage', prior.id, { reservedUsd: reserve });
        else
          await insert(
            tx,
            'usage',
            {
              messageId: m.id,
              reservedUsd: reserve,
              currency: 'USD',
              simulated: mode() === 'demo',
            },
            target.id,
          );
        return;
      }
      if (job.kind !== 'call') return;
      const lead = await get(tx, 'contacts', job.contact_id);
      const c = await get(tx, 'campaigns', job.payload.campaignId);
      const defer = async (date: Date, reason: string) => {
        await tx`update jobs set state='queued',run_at=${date},error=${reason},lease_until=null where id=${job.id} and org_id=${ctx.orgId}`;
        deferred = true;
      };
      if (c.data.status === 'Paused') {
        await defer(new Date(Date.now() + 60000), 'Campaign paused; waiting for resume');
        return;
      }
      if (mode() !== 'demo' && !inWindow(new Date(), { ...s, ...c.data })) {
        await defer(nextWindow(new Date(), { ...s, ...c.data }), 'Waiting for calling window');
        return;
      }
      const reasons = await eligibility(
        tx,
        lead,
        c,
        new Date(),
        true,
        !!job.payload.requestedCallback,
      );
      if (reasons.length) throw new Error(reasons.join('; '));
      const active = (await list(tx, 'calls')).filter(
        (x) => !['ended', 'failed'].includes(x.data.status),
      );
      if (
        active.length >= (s.concurrency || 1) ||
        active.filter((x) => x.data.campaignId === c.id).length >= (c.data.concurrency || 1)
      ) {
        await defer(new Date(Date.now() + 20000), 'Waiting for concurrency capacity');
        return;
      }
      if ((await list(tx, 'calls')).some((x) => x.data.jobId === job.id))
        throw new Error('Call already exists for job. Reconciliation required.');
      const agent = await get(tx, 'agent_versions', job.payload.agentVersionId);
      const cost = ((s.estimatedMinuteUsd || 0.2) * (agent.data.maxDurationSeconds || 480)) / 60;
      const usage = await list(tx, 'usage');
      const total = (rows: Entity[]) =>
        rows.reduce((n, x) => n + Number(x.data.actualUsd ?? x.data.reservedUsd ?? 0), 0);
      if (
        total(usage) + cost > s.budgetUsd ||
        total(usage.filter((x) => x.data.campaignId === c.id)) + cost > c.data.budgetUsd
      )
        throw new Error('Approximate USD spend cap exceeded');
      if (mode() !== 'demo') {
        if (!s.activated) throw new Error('Operator activation required');
        if (!s.assistants?.[agent.id]?.[c.data.type])
          throw new Error('Publish this agent version to Vapi in Agent settings first');
        assertDestination(lead.data.phone);
      }
      preparedCall = await insert(
        tx,
        'calls',
        {
          status: 'queued',
          autopilot: !!job.payload.autopilot,
          jobId: job.id,
          campaignId: c.id,
          agentVersionId: agent.id,
          simulated: mode() === 'demo',
          estimatedCostUsd: cost,
          providerCostUsd: null,
          humanContact: null,
          providerConnected: null,
          latencyMs: null,
        },
        lead.id,
      );
      await insert(
        tx,
        'usage',
        {
          callId: preparedCall.id,
          campaignId: c.id,
          reservedUsd: cost,
          currency: 'USD',
          simulated: mode() === 'demo',
        },
        lead.id,
      );
    });
    if (deferred) return true;
    await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      const s = (await settings(tx)).data;
      const lead = job.contact_id ? await get(tx, 'contacts', job.contact_id) : null;
      await autopilotGuard(tx, job.payload, job.contact_id);
      if (s.stopOutreach) throw new Error('Global stop is on');
      const reservedTotal = (await list(tx, 'usage')).reduce(
        (n, x) => n + Number(x.data.actualUsd ?? x.data.reservedUsd ?? 0),
        0,
      );
      if (reservedTotal > s.budgetUsd)
        throw new Error('USD cap changed or was exceeded before dispatch');
      if (lead && (await isSuppressed(tx, lead)))
        throw new Error('Contact suppressed immediately before dispatch');
      if (job.kind === 'call') {
        const call = await get(tx, 'calls', preparedCall!.id);
        if (!lead?.data.voicePermission || !lead.data.basis)
          throw new Error('Voice permission revoked before dispatch');
        const c = await get(tx, 'campaigns', job.payload.campaignId);
        if (c.data.status !== 'Running') throw new Error('Campaign paused before dispatch');
        if (mode() !== 'demo' && (!s.activated || !inWindow(new Date(), { ...s, ...c.data })))
          throw new Error('Outreach inactive or outside calling window');
        if (mode() === 'demo') {
          const routineAgent =
            job.payload.autopilot && lead!.data.agentDemoScenario !== 'engineering';
          const followupQuote = routineAgent
            ? 'Please email a service overview.'
            : 'Please ask an engineer to email me.';
          const analysis = {
            outcome: 'qualified',
            interest: routineAgent
              ? 'Receive service information'
              : 'Discuss maintenance with an engineer',
            serviceCategory: lead!.data.service,
            existingSystem: lead!.data.equipment || null,
            painPoints: 'Review maintenance needs',
            timeline: 'Next month',
            role: null,
            requestedNextAction:
              job.payload.autopilot && lead!.data.agentDemoScenario !== 'engineering'
                ? 'Send requested service information'
                : 'Arrange engineer follow-up',
            preferredChannel: 'email',
            humanContact: true,
            evidence: [{ field: 'timeline', quote: 'We are planning for next month.' }],
          };
          await patch(tx, 'calls', call.id, {
            providerId: `demo-${job.id}`,
            startedAt: new Date(Date.now() - 98000).toISOString(),
            recordingUnavailable: 'Simulated call · audio unavailable',
          });
          await applyCallEvent(
            tx,
            call,
            { type: 'status-update', status: 'in-progress' },
            `demo:${job.id}:started`,
          );
          if (job.payload.autopilot)
            await executeTool(tx, call, {
              id: `demo-pref-${job.id}`,
              function: {
                name: 'record_followup_preference',
                arguments: {
                  channel: 'email',
                  permitted: true,
                  evidence: followupQuote,
                },
              },
            });
          await applyCallEvent(
            tx,
            call,
            {
              type: 'end-of-call-report',
              startedAt: new Date(Date.now() - 98000).toISOString(),
              endedAt: new Date().toISOString(),
              endedReason: 'customer-ended-call',
              artifact: {
                messages: [
                  {
                    role: 'bot',
                    message:
                      'Hello, I’m World Technologies’ AI assistant. Is now a good time to discuss your water systems?',
                  },
                  {
                    role: 'user',
                    message:
                      'Yes. We are planning for next month. Our RO unit needs a maintenance review.',
                  },
                  {
                    role: 'bot',
                    message: routineAgent
                      ? 'Would you like an overview by email?'
                      : 'Would you like a human engineer to follow up, and which channel would you prefer?',
                  },
                  { role: 'user', message: followupQuote },
                ],
              },
              analysis: {
                summary: job.payload.autopilot
                  ? 'Simulated agent conversation. Follow-up preference was explicitly recorded by the call tool. Next actions are selected under the approved objective.'
                  : 'Simulated qualification: RO maintenance review for next month. Engineer email requested. Staff must review channel permission before sending.',
                structuredData: analysis,
              },
            },
            `demo:${job.id}:ended`,
          );
        } else {
          dispatched = true;
          const r = await placeCall(
            lead!,
            s.assistants[call.data.agentVersionId][c.data.type],
            call.id,
            job.payload.autopilot ? (await policy(tx))?.objective : undefined,
          );
          if (!('id' in r))
            throw new Error('Unexpected Vapi response; reconcile provider dashboard');
          await patch(tx, 'calls', call.id, { providerId: r.id, status: r.status || 'queued' });
          await tx`update jobs set provider_id=${r.id} where id=${job.id} and org_id=${ctx.orgId}`;
        }
      } else if (job.kind === 'send') {
        const m = await get(tx, 'messages', job.payload.messageId);
        if (m.data.status !== 'scheduled')
          throw new Error('Message cancelled, replied to, or no longer scheduled');
        const target = await assertMessageAllowed(tx, m);
        if (mode() !== 'demo')
          assertDestination(m.data.channel === 'email' ? target.data.email : target.data.phone);
        if (mode() === 'demo')
          await patch(tx, 'messages', m.id, {
            status: 'simulated-delivered',
            providerId: `demo-${job.id}`,
            simulated: true,
          });
        else {
          dispatched = true;
          if (m.data.channel === 'email') {
            const r = await sendEmail(m, target);
            if (r.error)
              throw Object.assign(new Error(`Resend rejected message (${r.error.name})`), {
                definite: true,
              });
            if (!r.data?.id) throw new Error('Ambiguous email response');
            await patch(tx, 'messages', m.id, { status: 'sent', providerId: r.data.id });
            await tx`update jobs set provider_id=${r.data.id} where id=${job.id} and org_id=${ctx.orgId}`;
          } else {
            const r = await sendSms(m, target);
            await patch(tx, 'messages', m.id, { status: r.status, providerId: r.sid });
            await tx`update jobs set provider_id=${r.sid} where id=${job.id} and org_id=${ctx.orgId}`;
          }
        }
        if (job.payload.autopilot) {
          const c = await caseFor(tx, lead!);
          await patch(tx, 'agent_cases', c.id, {
            state: 'Waiting',
            reason: 'Requested information sent; monitoring for a reply',
            nextAction: 'Monitor replies',
          });
        }
      } else if (job.kind === 'book') {
        if (mode() !== 'demo' && !s.activated) throw new Error('Outreach inactive');
        const m = await get(tx, 'meetings', job.payload.meetingId);
        if (mode() === 'demo' && !job.payload.autopilot)
          throw new Error('Demo requests cannot book external calendars');
        dispatched = mode() !== 'demo';
        const r = mode() === 'demo' ? { id: `demo-${m.id}` } : await bookCalendar(m);
        await patch(tx, 'meetings', m.id, {
          status: mode() === 'demo' ? 'Simulated booking' : 'Confirmed',
          providerId: r.id,
          simulated: mode() === 'demo',
          confirmedAt: new Date().toISOString(),
        });
        await tx`update jobs set provider_id=${r.id} where id=${job.id} and org_id=${ctx.orgId}`;
      } else throw new Error('Unknown job kind');
      await tx`update jobs set state='succeeded',lease_until=null,error=null,updated_at=now() where id=${job.id} and org_id=${ctx.orgId}`;
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : 'Worker failed';
    if (
      (e as { definite?: boolean }).definite ||
      error.startsWith('Calendar conflict:') ||
      (e as { statusCode?: number }).statusCode === 400
    )
      dispatched = false;
    await sql`update jobs set state=${dispatched ? 'ambiguous' : 'failed'},error=${error.slice(0, 500)},lease_until=null,updated_at=now() where id=${job.id}`;
    await tenant(ctx, async (tx) => {
      if (job.payload.autopilot) {
        const c = await caseFor(tx, await get(tx, 'contacts', job.contact_id));
        await patch(tx, 'agent_cases', c.id, {
          state: 'Blocked',
          reason: error,
          nextAction: dispatched
            ? 'Reconcile provider acceptance'
            : 'Resolve setup, permission or budget issue',
        });
      }
      if (preparedCall) {
        await patch(tx, 'calls', preparedCall.id, {
          status: dispatched ? 'ambiguous' : 'failed',
          summary: error.slice(0, 300),
        });
        if (!dispatched) {
          const u = (await list(tx, 'usage')).find((x) => x.data.callId === preparedCall!.id);
          if (u) await patch(tx, 'usage', u.id, { reservedUsd: 0 });
        }
      }
      if (job.kind === 'book')
        await patch(tx, 'meetings', job.payload.meetingId, {
          status: error.startsWith('Calendar conflict:')
            ? 'Conflict'
            : dispatched
              ? 'Reconciliation required'
              : 'Failed',
          error: error.slice(0, 300),
        });
      if (job.kind === 'send' && !dispatched) {
        const u = (await list(tx, 'usage')).find((x) => x.data.messageId === job.payload.messageId);
        if (u) await patch(tx, 'usage', u.id, { reservedUsd: 0 });
      }
      if (job.kind === 'send')
        await patch(tx, 'messages', job.payload.messageId, {
          status: dispatched ? 'reconciliation-required' : 'failed',
          deliveryError: error.slice(0, 300),
        });
    });
  }
  return true;
}
export async function reconcileKnownCalls() {
  const calls =
    await sql`select * from calls where data->>'simulated'='false' and data->>'status' not in ('ended','failed') and created_at<now()-interval '15 minutes' limit 10`;
  for (const call of calls) {
    try {
      let id = call.data.providerId;
      if (!id) {
        const candidates = await vapi().calls.list(
          { limit: 100, phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID },
          { maxRetries: 0, timeoutInSeconds: 10 },
        );
        id = candidates.find((x) => x.name === `wt-${call.id}`)?.id;
      }
      if (!id) continue;
      const p = await reconcileCall(id);
      await tenant(
        { orgId: call.org_id, userId: '10000000-0000-4000-8000-000000000003', role: 'admin' },
        async (tx) => {
          await patch(tx, 'calls', call.id, { providerId: id });
          if (p.status === 'ended') {
            await applyCallEvent(
              tx,
              call as Entity,
              { ...p, type: 'end-of-call-report' },
              `reconcile:${id}:ended`,
            );
            await tx`update jobs set state='succeeded',provider_id=${id},error='Reconciled using Vapi call identity' where id=${call.data.jobId} and org_id=${call.org_id}`;
          }
        },
      );
    } catch {
      /* Read-only reconciliation retries next pass. Paid actions are never repeated. */
    }
  }
}
