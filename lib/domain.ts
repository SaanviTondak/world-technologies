import { discoveryAction } from './discovery';
import { agentEvent, policy, autopilotAction } from './autopilot';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { sql, type Tx, list, get, insert, patch, lockOrg, writeAccess } from './db';
import { type Context, type Data, type Entity } from './types';
import { mode, readiness } from './config';
import { inWindow, nextWindow } from './scheduling';
import { validateLead, csvPreview, extractionSchema } from './validation';
import { agentConfigSchema } from './agent';
export async function settings(tx: Tx) {
  return (
    (await list(tx, 'settings'))[0] ||
    (await insert(tx, 'settings', {
      stopOutreach: true,
      activated: false,
      concurrency: 1,
      budgetUsd: 50,
      estimatedMinuteUsd: 0.2,
      cooldownHours: 48,
      retentionDays: 90,
      startHour: 9,
      endHour: 18,
      weekdays: [1, 2, 3, 4, 5],
      exclusionDates: [],
      timezone: 'Asia/Singapore',
    }))
  );
}
export async function isSuppressed(tx: Tx, lead: Entity, channel = 'all') {
  return (
    !!lead.data.suppressed ||
    (await list(tx, 'suppressions')).some(
      (x) =>
        (x.contact_id === lead.id ||
          (!!lead.data.phone && x.data.phone === lead.data.phone) ||
          (!!lead.data.email && x.data.email === lead.data.email)) &&
        ['all', channel].includes(x.data.channel),
    )
  );
}
export async function eligibility(
  tx: Tx,
  lead: Entity,
  campaign: Entity,
  now = new Date(),
  execution = false,
  requestedCallback = false,
) {
  const reasons: string[] = [];
  const s = (await settings(tx)).data;
  if (lead.data.voiceTest) reasons.push('Browser voice-test persona; never contacted');
  if (await isSuppressed(tx, lead, 'phone')) reasons.push('Do not contact');
  if (!lead.data.voicePermission || !lead.data.basis)
    reasons.push('Voice contact basis requires staff review');
  if (!lead.data.phone) reasons.push('No phone number');
  if (s.stopOutreach) reasons.push('Global stop is on');
  if (execution && campaign.data.status !== 'Running') reasons.push('Campaign is not running');
  if (['Closed', 'Won'].includes(lead.data.stage)) reasons.push('Lead is closed');
  const calls = (await list(tx, 'calls', lead.id)).filter((x) => x.data.campaignId === campaign.id);
  if (!requestedCallback && calls.length >= (campaign.data.retryLimit ?? 1) + 1)
    reasons.push('Retry limit reached');
  const allCalls = await list(tx, 'calls', lead.id);
  if (
    !requestedCallback &&
    allCalls.some(
      (x) => new Date(x.created_at).getTime() > now.getTime() - (s.cooldownHours ?? 48) * 3600000,
    )
  )
    reasons.push('Contact cooldown active');
  if (execution && mode() !== 'demo' && !inWindow(now, { ...s, ...campaign.data }))
    reasons.push('Outside calling window');
  if (mode() !== 'demo' && lead.data.demo) reasons.push('Fictional record cannot route live');
  return reasons;
}
export async function enqueue(
  tx: Tx,
  kind: string,
  contactId: string | undefined,
  payload: Data,
  key: string,
  runAt = new Date(),
) {
  const [job] =
    await tx`insert into jobs(org_id,contact_id,kind,payload,idempotency_key,run_at) values (current_setting('app.org_id')::uuid,${contactId || null},${kind},${sql.json(payload)},${key},${runAt}) on conflict(org_id,idempotency_key) do nothing returning *`;
  return job;
}
export async function createLead(tx: Tx, input: unknown) {
  const d = validateLead(input);
  const matches = (await list(tx, 'contacts')).filter(
    (x) =>
      x.data.name.toLowerCase() === d.name.toLowerCase() &&
      x.data.company.toLowerCase() === d.company.toLowerCase() &&
      (d.email
        ? x.data.email.toLowerCase() === d.email.toLowerCase()
        : !!d.phone && x.data.phone === d.phone),
  );
  if (matches.length)
    throw new Error(
      'Possible duplicate person at this company. Review the existing record. Shared phone alone is not a duplicate.',
    );
  const lead = await insert(tx, 'contacts', { ...d, demo: mode() === 'demo', suppressed: false });
  await agentEvent(tx, lead.id, `intake:${lead.id}`);
  return lead;
}
export async function suppress(
  tx: Tx,
  lead: Entity,
  reason: string,
  channel = 'all',
  source = 'operator',
) {
  await lockOrg(tx);
  await insert(
    tx,
    'suppressions',
    {
      reason,
      channel,
      source,
      phone: lead.data.phone,
      email: lead.data.email,
      at: new Date().toISOString(),
    },
    lead.id,
  );
  const matches = (await list(tx, 'contacts')).filter(
    (x) =>
      x.id === lead.id ||
      (lead.data.phone && x.data.phone === lead.data.phone) ||
      (lead.data.email && x.data.email === lead.data.email),
  );
  for (const x of matches) {
    if (channel === 'all')
      await patch(tx, 'contacts', x.id, { suppressed: true, stage: 'Suppressed' });
    await tx`update jobs set state='cancelled',error='Contact suppressed',updated_at=now() where org_id=current_setting('app.org_id')::uuid and contact_id=${x.id} and state='queued' and kind in ('call','send')`;
    for (const m of (await list(tx, 'messages', x.id)).filter(
      (x) =>
        ['draft', 'scheduled', 'queued'].includes(x.data.status) &&
        (channel === 'all' || x.data.channel === channel),
    ))
      await patch(tx, 'messages', m.id, { status: 'cancelled', reason: 'Contact suppressed' });
  }
}
export async function incomingReply(
  tx: Tx,
  lead: Entity,
  channel: string,
  body: string,
  key: string,
  threadId?: string,
) {
  const message = await insert(
    tx,
    'messages',
    {
      threadId,
      channel,
      direction: 'inbound',
      body,
      status: mode() === 'demo' ? 'simulated-received' : 'received',
      providerId: key,
      simulated: mode() === 'demo',
    },
    lead.id,
  );
  await tx`update jobs set state='cancelled',error='Reply received; staff review required',updated_at=now() where org_id=current_setting('app.org_id')::uuid and contact_id=${lead.id} and state='queued' and kind in ('call','send')`;
  for (const m of (await list(tx, 'messages', lead.id)).filter(
    (x) => x.id !== message.id && ['scheduled', 'queued'].includes(x.data.status),
  ))
    await patch(tx, 'messages', m.id, { status: 'paused', reason: 'Reply received' });
  if (/\b(stop|unsubscribe|do not contact|remove me)\b/i.test(body))
    await suppress(tx, lead, 'Inbound opt-out', 'all', channel);
  const cfg = await policy(tx);
  const managed =
    cfg?.enabled &&
    cfg.sources.includes(lead.data.source) &&
    (await list(tx, 'agent_cases', lead.id)).length > 0;
  if (managed)
    await agentEvent(tx, lead.id, `reply:${message.id}`, { kind: 'reply', messageId: message.id });
  else
    await insert(
      tx,
      'tasks',
      {
        title: 'Reply received · review and respond',
        status: 'Open',
        owner: lead.data.owner,
        dueAt: new Date().toISOString(),
        messageId: message.id,
      },
      lead.id,
    );
  return message;
}
export async function applyCallEvent(tx: Tx, call: Entity, event: Data, key: string) {
  const prior =
    await tx`select id from call_events where org_id=current_setting('app.org_id')::uuid and data->>'eventKey'=${key}`;
  if (prior.length) return { duplicate: true };
  await insert(
    tx,
    'call_events',
    {
      callId: call.id,
      eventKey: key,
      type: event.type,
      status: event.status,
      receivedAt: new Date().toISOString(),
    },
    call.contact_id || undefined,
  );
  const current = await get(tx, 'calls', call.id);
  const d: Data = {};
  const rank: Record<string, number> = {
    queued: 0,
    ringing: 1,
    'in-progress': 2,
    forwarding: 3,
    ended: 4,
  };
  const status = event.type === 'end-of-call-report' ? 'ended' : event.status;
  if (status && rank[status] !== undefined && rank[status] >= (rank[current.data.status] ?? 0))
    d.status = status;
  if (status === 'in-progress') d.providerConnected = true;
  if (event.type === 'transcript' && event.transcriptType === 'final')
    d.transcript = [
      ...(current.data.transcript || []),
      { role: event.role, text: event.transcript },
    ];
  if (event.type === 'end-of-call-report') {
    d.endedReason = event.endedReason || 'unknown';
    d.endedAt = event.endedAt || event.call?.endedAt || new Date().toISOString();
    d.startedAt = event.startedAt || event.call?.startedAt || current.data.startedAt;
    if (d.startedAt)
      d.durationSeconds = Math.max(
        0,
        (new Date(d.endedAt).getTime() - new Date(d.startedAt).getTime()) / 1000,
      );
    if (typeof event.cost === 'number') d.providerCostUsd = event.cost;
    if (event.artifact?.messages)
      d.transcript = event.artifact.messages
        .filter(
          (x: Data) =>
            ['user', 'bot', 'assistant'].includes(x.role) && typeof x.message === 'string',
        )
        .map((x: Data) => ({ role: x.role === 'bot' ? 'assistant' : x.role, text: x.message }));
    if (event.artifact?.recordingUrl) d.recordingAvailable = true; // Resolve authenticated provider URL on demand, never expose artifact URLs in snapshots.
    const raw = event.analysis?.structuredData;
    const result = extractionSchema.safeParse(raw);
    if (result.success) {
      d.analysis = result.data;
      d.outcome = result.data.outcome;
      d.humanContact = result.data.humanContact;
    }
    d.summary =
      typeof event.analysis?.summary === 'string'
        ? event.analysis.summary
        : current.data.summary || 'Call ended. Analysis pending or unavailable.';
    d.providerConnected =
      current.data.providerConnected === true ||
      d.humanContact === true ||
      d.outcome === 'voicemail'
        ? true
        : (current.data.providerConnected ?? null);
    if (!current.data.finalized) d.finalized = true;
    if (d.analysis && !current.data.analysisApplied) {
      d.analysisApplied = true;
      const lead = await get(tx, 'contacts', call.contact_id!);
      if (!(await isSuppressed(tx, lead))) {
        if (d.humanContact === true) {
          const updates: Data = {
            stage: d.outcome === 'qualified' ? 'Qualified' : 'Contacted',
            aiSuggested: d.analysis,
            extractionSourceCallId: call.id,
          };
          for (const [field, extracted] of [
            ['equipment', 'existingSystem'],
            ['painPoints', 'painPoints'],
            ['timeline', 'timeline'],
            ['role', 'role'],
          ] as const)
            if ((!lead.data[field] || lead.data[field] === 'Unknown') && d.analysis[extracted])
              updates[field] = d.analysis[extracted];
          await patch(tx, 'contacts', lead.id, updates);
        }
        if (!current.data.autopilot && d.analysis?.requestedNextAction)
          await insert(
            tx,
            'tasks',
            {
              title: d.analysis.requestedNextAction,
              status: 'Open',
              owner: lead.data.owner,
              dueAt: new Date(Date.now() + 86400000).toISOString(),
              callId: call.id,
            },
            lead.id,
          );
        if (
          !current.data.autopilot &&
          !current.data.webTest &&
          d.humanContact === true &&
          ['email', 'sms'].includes(d.analysis?.preferredChannel)
        ) {
          const channel = d.analysis.preferredChannel;
          const template = (await list(tx, 'templates')).find(
            (t) =>
              t.data.approved &&
              t.data.automationEnabled &&
              t.data.channel === channel &&
              (t.data.outcomes || []).includes(d.outcome),
          );
          const canAutomate =
            !!template &&
            lead.data[channel + 'Permission'] &&
            !(await settings(tx)).data.stopOutreach;
          const message = await insert(
            tx,
            'messages',
            {
              channel,
              direction: 'outbound',
              status: canAutomate ? 'scheduled' : 'draft',
              subject: 'Requested follow-up from World Technologies',
              body:
                template?.data.body ||
                'Thank you for your time. An engineer can review your water-treatment requirements. Please let us know a suitable time for a follow-up.',
              callId: call.id,
              templateId: template?.id || null,
              simulated: current.data.simulated,
            },
            lead.id,
          );
          if (canAutomate)
            await enqueue(tx, 'send', lead.id, { messageId: message.id }, `send:${message.id}`);
        }
      }
    }

    if (
      !current.data.autopilot &&
      !current.data.retryConsidered &&
      ['voicemail', 'no-answer', 'busy'].includes(d.outcome || event.endedReason) &&
      call.data.campaignId
    ) {
      d.retryConsidered = true;
      const campaign = await get(tx, 'campaigns', call.data.campaignId);
      const lead = await get(tx, 'contacts', call.contact_id!);
      const s = (await settings(tx)).data;
      const attempts = (await list(tx, 'calls', lead.id)).filter(
        (x) => x.data.campaignId === campaign.id,
      ).length;
      if (
        campaign.data.status === 'Running' &&
        !(await isSuppressed(tx, lead)) &&
        attempts <= (campaign.data.retryLimit || 0)
      ) {
        const next = new Date(
          Date.now() + Math.max(campaign.data.retryHours || 48, s.cooldownHours || 48) * 3600000,
        );
        await enqueue(
          tx,
          'call',
          lead.id,
          { campaignId: campaign.id, agentVersionId: call.data.agentVersionId },
          `call:${campaign.id}:${lead.id}:${attempts}`,
          nextWindow(next, { ...s, ...campaign.data }),
        );
      }
    }
    const usage = (await list(tx, 'usage')).find((x) => x.data.callId === call.id);
    if (!usage && d.providerCostUsd != null)
      await insert(
        tx,
        'usage',
        {
          callId: call.id,
          campaignId: call.data.campaignId,
          actualUsd: d.providerCostUsd,
          reservedUsd: 0,
          currency: 'USD',
          simulated: current.data.simulated,
        },
        call.contact_id || undefined,
      );
    if (usage && d.providerCostUsd != null)
      await patch(tx, 'usage', usage.id, { actualUsd: d.providerCostUsd, reservedUsd: 0 });
  }
  await patch(tx, 'calls', call.id, d);
  if (current.data.autopilot && d.analysis && !current.data.analysisApplied)
    await agentEvent(tx, call.contact_id!, `analysis:${call.id}`, {
      kind: 'call',
      callId: call.id,
    });
  return { ok: true };
}
export async function action(ctx: Context, tx: Tx, input: Data): Promise<any> {
  writeAccess(ctx);
  await lockOrg(tx);
  if (['saveAutopilot', 'agentOwnership', 'admitBatch', 'demoAutopilot'].includes(input.action))
    return autopilotAction(ctx, tx, input);
  if (
    [
      'saveDiscovery',
      'runDiscovery',
      'demoDiscovery',
      'admitProspect',
      'rejectProspect',
      'resolveDiscoveryJob',
    ].includes(input.action)
  )
    return discoveryAction(ctx, tx, input);
  switch (input.action) {
    case 'createLead':
      return createLead(tx, input.data);
    case 'updateLead': {
      const lead = await get(tx, 'contacts', z.uuid().parse(input.id));
      const d = validateLead({ ...lead.data, ...input.data });
      const updated = await patch(tx, 'contacts', lead.id, d);
      await agentEvent(tx, lead.id, `correction:${randomUUID()}`);
      return updated;
    }
    case 'importPreview':
      return csvPreview(z.string().parse(input.csv), input.mapping || {});
    case 'import': {
      const preview = csvPreview(z.string().parse(input.csv), input.mapping || {});
      if (preview.some((x) => x.errors.length))
        throw new Error('Correct all row errors before importing');
      const imported = [];
      for (const row of preview) imported.push(await createLead(tx, row.data));
      return { count: imported.length, ids: imported.map((x) => x.id) };
    }
    case 'suppress':
      return suppress(
        tx,
        await get(tx, 'contacts', z.uuid().parse(input.id)),
        z.string().min(1).max(500).parse(input.reason),
      );
    case 'createCampaign': {
      const d = z
        .object({
          name: z.string().min(1).max(200),
          type: z.enum(['cold', 'enquiry']),
          budgetUsd: z.number().positive().max(10000),
          retryLimit: z.number().int().min(0).max(3).default(1),
          retryHours: z.number().min(24).max(720).default(48),
          startHour: z.number().int().min(0).max(22).default(9),
          endHour: z.number().int().min(1).max(23).default(18),
        })
        .parse(input.data);
      if (d.endHour <= d.startHour) throw new Error('Calling window end must be later than start');
      const agents = await list(tx, 'agent_versions');
      const agent = agents.find((x) => x.data.published);
      if (!agent) throw new Error('Publish an agent version first');
      return insert(tx, 'campaigns', {
        ...d,
        status: 'Draft',
        concurrency: 1,
        agentVersionId: agent.id,
        weekdays: [1, 2, 3, 4, 5],
        timezone: 'Asia/Singapore',
        exclusionDates: [],
      });
    }
    case 'addMembers': {
      const c = await get(tx, 'campaigns', z.uuid().parse(input.id));
      if (c.data.status === 'Archived') throw new Error('Campaign archived');
      for (const id of z.array(z.uuid()).max(1000).parse(input.contactIds)) {
        await get(tx, 'contacts', id);
        await tx`insert into campaign_memberships(org_id,contact_id,data) values (${ctx.orgId},${id},${sql.json({ campaignId: c.id })}) on conflict do nothing`;
      }
      return { ok: true };
    }
    case 'campaignPreview': {
      const c = await get(tx, 'campaigns', input.id);
      const rows = [];
      for (const m of (await list(tx, 'campaign_memberships')).filter(
        (x) => x.data.campaignId === c.id,
      )) {
        const lead = await get(tx, 'contacts', m.contact_id!);
        rows.push({
          id: lead.id,
          name: lead.data.name,
          company: lead.data.company,
          reasons: await eligibility(tx, lead, c),
        });
      }
      return rows;
    }
    case 'campaignState': {
      const c = await get(tx, 'campaigns', z.uuid().parse(input.id));
      const status = z.enum(['Running', 'Paused', 'Archived']).parse(input.status);
      if (c.data.status === 'Archived') throw new Error('Archived campaigns cannot restart');
      const s = await settings(tx);
      if (status === 'Running') {
        if (
          mode() !== 'demo' &&
          (!s.data.activated || !readiness().find((x) => x.capability === 'voice')?.ready)
        )
          throw new Error('Activate outbound in Settings after completing Vapi setup');
        let count = 0;
        for (const m of (await list(tx, 'campaign_memberships')).filter(
          (x) => x.data.campaignId === c.id,
        )) {
          const lead = await get(tx, 'contacts', m.contact_id!);
          if (!(await eligibility(tx, lead, c)).length) {
            const calls = (await list(tx, 'calls', lead.id)).filter(
              (x) => x.data.campaignId === c.id,
            );
            await enqueue(
              tx,
              'call',
              lead.id,
              { campaignId: c.id, agentVersionId: c.data.agentVersionId },
              `call:${c.id}:${lead.id}:${calls.length}`,
              mode() === 'demo' ? new Date() : nextWindow(new Date(), { ...s.data, ...c.data }),
            );
            count++;
          }
        }
        if (!count) throw new Error('No eligible leads. Review campaign exclusions.');
      }
      return patch(tx, 'campaigns', c.id, { status });
    }
    case 'demoCall': {
      if (mode() !== 'demo') throw new Error('Simulation is available only in demo mode');
      const c = await get(tx, 'campaigns', input.campaignId);
      const l = await get(tx, 'contacts', input.id);
      if ((await eligibility(tx, l, c)).length)
        throw new Error((await eligibility(tx, l, c)).join('; '));
      await patch(tx, 'campaigns', c.id, { status: 'Running' });
      return enqueue(
        tx,
        'call',
        l.id,
        { campaignId: c.id, agentVersionId: c.data.agentVersionId },
        `demo-call:${randomUUID()}`,
      );
    }
    case 'saveTemplate': {
      writeAccess(ctx, true);
      const d = z
        .object({
          name: z.string().min(1).max(200),
          channel: z.enum(['email', 'sms']),
          body: z.string().min(1).max(5000),
          approved: z.boolean(),
          automationEnabled: z.boolean(),
          outcomes: z.array(z.enum(['qualified', 'callback'])).max(2),
        })
        .parse(input.data);
      if (d.automationEnabled && (!d.approved || !d.outcomes.length))
        throw new Error('Automation requires an approved template and defined outcomes');
      return input.id
        ? patch(tx, 'templates', z.uuid().parse(input.id), d)
        : insert(tx, 'templates', d);
    }
    case 'scheduleCallback': {
      const lead = await get(tx, 'contacts', z.uuid().parse(input.id));
      const c = await get(tx, 'campaigns', z.uuid().parse(input.campaignId));
      const due = new Date(z.iso.datetime({ offset: true }).parse(input.dueAt));
      if (due <= new Date()) throw new Error('Callback must be in the future');
      if ((await eligibility(tx, lead, c, new Date(), false, true)).length)
        throw new Error('Contact is not eligible for a callback');
      await patch(tx, 'campaigns', c.id, { status: 'Running' });
      return enqueue(
        tx,
        'call',
        lead.id,
        { campaignId: c.id, agentVersionId: c.data.agentVersionId, requestedCallback: true },
        `callback:${lead.id}:${due.toISOString()}`,
        nextWindow(due, { ...(await settings(tx)).data, ...c.data }),
      );
    }
    case 'createDraft': {
      const lead = await get(tx, 'contacts', z.uuid().parse(input.contactId));
      if (await isSuppressed(tx, lead)) throw new Error('Contact suppressed');
      const d = z
        .object({
          channel: z.enum(['email', 'sms']),
          body: z.string().min(1).max(20000),
          subject: z.string().max(300).default('Follow-up from World Technologies'),
        })
        .parse(input.data);
      return insert(
        tx,
        'messages',
        { ...d, status: 'draft', direction: 'outbound', simulated: mode() === 'demo' },
        lead.id,
      );
    }
    case 'editDraft': {
      const m = await get(tx, 'messages', input.id);
      if (m.data.status !== 'draft') throw new Error('Only drafts are editable');
      return patch(tx, 'messages', m.id, { body: z.string().min(1).max(20000).parse(input.body) });
    }
    case 'send': {
      const m = await get(tx, 'messages', input.id);
      if (m.data.status !== 'draft') throw new Error('Only unsent drafts can be queued');
      await assertMessageAllowed(tx, m);
      const when = input.runAt
        ? new Date(z.iso.datetime({ offset: true }).parse(input.runAt))
        : new Date();
      await enqueue(tx, 'send', m.contact_id!, { messageId: m.id }, `send:${m.id}`, when);
      return patch(tx, 'messages', m.id, { status: 'scheduled', runAt: when.toISOString() });
    }
    case 'demoReply': {
      if (mode() !== 'demo') throw new Error('Demo only');
      const m = await get(tx, 'messages', input.id);
      const s = (await settings(tx)).data;
      if (m.data.channel === 'sms' && !s.smsTwoWay)
        throw new Error('This SMS sender is one-way. Replies are not supported.');
      return incomingReply(
        tx,
        await get(tx, 'contacts', m.contact_id!),
        m.data.channel,
        z.string().min(1).max(20000).parse(input.body),
        `demo-reply:${randomUUID()}`,
        m.data.threadId,
      );
    }
    case 'createTask': {
      const lead = await get(tx, 'contacts', input.contactId);
      const d = z
        .object({
          title: z.string().min(1).max(500),
          owner: z.string().max(150).default('Unassigned'),
          dueAt: z.iso.datetime({ offset: true }),
        })
        .parse(input.data);
      return insert(tx, 'tasks', { ...d, status: 'Open' }, lead.id);
    }
    case 'completeTask':
      return patch(tx, 'tasks', input.id, { status: 'Completed' });
    case 'meetingRequest': {
      const lead = await get(tx, 'contacts', input.contactId);
      const start = z.iso.datetime({ offset: true }).parse(input.start);
      if (new Date(start) <= new Date()) throw new Error('Choose a future time');
      const meeting = await insert(
        tx,
        'meetings',
        {
          title: z
            .string()
            .max(300)
            .parse(input.title || 'Engineer discussion'),
          start,
          end: new Date(new Date(start).getTime() + 1800000).toISOString(),
          status: 'Pending request',
          notes: input.notes || '',
          owner: lead.data.owner,
          simulated: mode() === 'demo',
        },
        lead.id,
      );
      return meeting;
    }
    case 'bookMeeting': {
      const m = await get(tx, 'meetings', input.id);
      if (!['Pending request', 'Conflict', 'Failed'].includes(m.data.status))
        throw new Error('Meeting already queued or confirmed');
      if (mode() === 'demo' || !readiness().find((x) => x.capability === 'calendar')?.ready)
        throw new Error('Google Calendar setup required. Request remains pending.');
      await enqueue(tx, 'book', m.contact_id!, { meetingId: m.id }, `book:${m.id}`);
      return patch(tx, 'meetings', m.id, { status: 'Booking queued' });
    }
    case 'saveAgent': {
      writeAccess(ctx, true);
      const d = agentConfigSchema.parse(input.data);
      return insert(tx, 'agent_versions', {
        ...d,
        published: true,
        version: (await list(tx, 'agent_versions')).length + 1,
        reviewedAt: new Date().toISOString(),
      });
    }
    case 'saveKnowledge': {
      writeAccess(ctx, true);
      return insert(
        tx,
        'knowledge_sources',
        z
          .object({
            title: z.string().min(1).max(200),
            content: z.string().max(20000),
            status: z.enum(['Draft', 'Approved']),
            url: z.string().max(2000).default(''),
          })
          .parse(input.data),
      );
    }
    case 'approveKnowledge': {
      writeAccess(ctx, true);
      return patch(tx, 'knowledge_sources', input.id, {
        status: 'Approved',
        reviewedAt: new Date().toISOString(),
      });
    }
    case 'saveSettings': {
      writeAccess(ctx, true);
      const d = z
        .object({
          stopOutreach: z.boolean(),
          concurrency: z.number().int().min(1).max(10),
          budgetUsd: z.number().positive().max(10000),
          estimatedMinuteUsd: z.number().positive().max(10),
          estimatedSmsUsd: z.number().nonnegative().max(10),
          estimatedEmailUsd: z.number().nonnegative().max(10),
          cooldownHours: z.number().min(24).max(720),
          retentionDays: z.number().int().min(7).max(3650),
          startHour: z.number().int().min(0).max(22),
          endHour: z.number().int().min(1).max(23),
          exclusionDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(365),
          smsTwoWay: z.boolean(),
        })
        .parse(input.data);
      if (d.endHour <= d.startHour) throw new Error('Calling window is invalid');
      if (d.smsTwoWay && mode() !== 'demo' && process.env.TWILIO_SMS_TWO_WAY !== 'true')
        throw new Error('Two-way sender must be provisioned and TWILIO_SMS_TWO_WAY=true');
      const updated = await patch(tx, 'settings', (await settings(tx)).id, d);
      const cfg = await policy(tx);
      if (cfg?.enabled && !d.stopOutreach)
        for (const l of await list(tx, 'contacts'))
          if (cfg.sources.includes(l.data.source))
            await agentEvent(tx, l.id, `controls:${randomUUID()}`);
      return updated;
    }
    case 'activate': {
      writeAccess(ctx, true);
      if (mode() === 'demo')
        throw new Error(
          'Demo never activates real outreach. Set APP_MODE=test and configure providers server-side.',
        );
      if (input.confirmation !== 'ENABLE RESTRICTED OUTREACH')
        throw new Error('Explicit activation phrase required');
      if (!readiness().find((x) => x.capability === 'voice')?.ready)
        throw new Error('Complete Vapi integration setup first');
      return patch(tx, 'settings', (await settings(tx)).id, {
        activated: true,
        activatedBy: ctx.userId,
        activatedAt: new Date().toISOString(),
      });
    }
    case 'cancelJob': {
      const [j] =
        await tx`select * from jobs where id=${z.uuid().parse(input.id)} and org_id=${ctx.orgId} for update`;
      if (!j || !['queued', 'failed'].includes(j.state))
        throw new Error(
          'Job is already processing or requires reconciliation; it cannot be cancelled as pending work',
        );
      await tx`update jobs set state='cancelled',updated_at=now() where id=${j.id} and org_id=${ctx.orgId}`;
      if (j.kind === 'send')
        await patch(tx, 'messages', j.payload.messageId, { status: 'cancelled' });
      if (j.kind === 'book')
        await patch(tx, 'meetings', j.payload.meetingId, {
          status: 'Pending request',
          error: 'Queued booking cancelled by operator',
        });
      return { ok: true };
    }
    case 'retryJob': {
      const [j] =
        await tx`select * from jobs where id=${z.uuid().parse(input.id)} and org_id=${ctx.orgId}`;
      if (
        !j ||
        j.state !== 'failed' ||
        j.provider_id ||
        (j.kind === 'call' && (await list(tx, 'calls')).some((x) => x.data.jobId === j.id))
      )
        throw new Error(
          'Only definitively failed jobs without provider acceptance can retry. Ambiguous jobs require reconciliation.',
        );
      if (j.kind === 'send')
        await patch(tx, 'messages', j.payload.messageId, {
          status: 'scheduled',
          deliveryError: null,
        });
      if (j.kind === 'book')
        await patch(tx, 'meetings', j.payload.meetingId, { status: 'Booking queued', error: null });
      await tx`update jobs set state='queued',error=null,run_at=now() where id=${j.id} and org_id=${ctx.orgId}`;
      return { ok: true };
    }
    default:
      throw new Error('Unknown action');
  }
}
export async function assertMessageAllowed(tx: Tx, m: Entity) {
  const lead = await get(tx, 'contacts', m.contact_id!);
  const s = (await settings(tx)).data;
  if (lead.data.voiceTest) throw new Error('Browser voice-test persona is never contacted');
  if (s.stopOutreach) throw new Error('Global stop is on');
  if (await isSuppressed(tx, lead, m.data.channel)) throw new Error('Contact suppressed');
  if (!lead.data[m.data.channel === 'email' ? 'emailPermission' : 'smsPermission'])
    throw new Error(`Explicit ${m.data.channel} opt-in is required`);
  if (
    mode() !== 'demo' &&
    (!s.activated || !readiness().find((x) => x.capability === m.data.channel)?.ready)
  )
    throw new Error(`Setup required for ${m.data.channel}; enable restricted outreach in Settings`);
  return lead;
}
export const eventHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
