import { NextRequest, NextResponse } from 'next/server';
import { context, mutationOrigin, limitedBody, rateLimit, errorStatus } from '@/lib/auth';
import { sql, tenant, list, insert, patch, get, writeAccess } from '@/lib/db';
import { tables } from '@/lib/types';
import { action, settings, applyCallEvent } from '@/lib/domain';
import { readiness, mode } from '@/lib/config';
import { csvExport } from '@/lib/validation';
import { ingestWebsite } from '@/lib/ingestion';
import { publishAssistant, availableSlots, lookupCalendarEvent, vapi } from '@/lib/providers';
import { agentConfigSchema } from '@/lib/agent';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  try {
    const ctx = await context(req);
    await rateLimit(`read:${ctx.orgId}:${ctx.userId}`, 240);
    const result = await tenant(ctx, async (tx) => {
      if (req.nextUrl.searchParams.get('export') === 'leads') {
        await insertAccessAudit(ctx, 'leads.export');
        return csvExport(
          (await list(tx, 'contacts')).map((x) => x.data),
          ['company', 'name', 'email', 'phone', 'stage', 'service', 'source', 'owner', 'basis'],
        );
      }
      const data: Record<string, unknown> = {};
      for (const table of tables) if (table !== 'crawl_hosts') data[table] = await list(tx, table);
      data.jobs =
        await tx`select id,contact_id,kind,payload,state,run_at,attempts,error,provider_id,created_at from jobs where org_id=${ctx.orgId} order by created_at desc limit 100`;
      data.memberships =
        await tx`select user_id,role,email from memberships where org_id=${ctx.orgId}`;
      data.integrationStatus = readiness();
      data.mode = mode();
      data.context = ctx;
      return data;
    });
    if (typeof result === 'string')
      return new NextResponse(result, {
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="leads.csv"',
          'Cache-Control': 'no-store',
        },
      });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Unable to load workspace' },
      { status: errorStatus(e) },
    );
  }
}
async function insertAccessAudit(ctx: Awaited<ReturnType<typeof context>>, name: string) {
  await sql`insert into audit_entries(org_id,data) values(${ctx.orgId},${sql.json({ action: name, actor: ctx.userId, at: new Date().toISOString() })})`;
}
export async function POST(req: NextRequest) {
  try {
    mutationOrigin(req);
    const ctx = await context(req);
    await rateLimit(`write:${ctx.orgId}:${ctx.userId}`);
    const input = JSON.parse(await limitedBody(req));
    writeAccess(ctx);
    if (input.action === 'reconcileJob') {
      if (mode() === 'demo')
        throw new Error('Provider reconciliation is available only in configured test/live mode');
      const job = await tenant(ctx, async (tx) => {
        const [j] = await tx`select * from jobs where id=${input.id} and org_id=${ctx.orgId}`;
        if (!j || j.state !== 'ambiguous') throw new Error('Only ambiguous jobs can be reconciled');
        return j;
      });
      if (job.kind === 'book') {
        const meeting = await tenant(ctx, (tx) => get(tx, 'meetings', job.payload.meetingId));
        const event = await lookupCalendarEvent(meeting.id);
        if (!event)
          throw new Error(
            'No calendar event found yet. Review provider logs; no write was retried.',
          );
        return NextResponse.json(
          await tenant(ctx, async (tx) => {
            await patch(tx, 'meetings', meeting.id, {
              status: 'Confirmed',
              providerId: event.id,
              confirmedAt: new Date().toISOString(),
              error: null,
            });
            await tx`update jobs set state='succeeded',provider_id=${event.id},error='Read-only calendar reconciliation succeeded' where id=${job.id} and org_id=${ctx.orgId}`;
            return { status: 'confirmed' };
          }),
        );
      }
      if (job.kind === 'call') {
        const call = await tenant(ctx, async (tx) =>
          (await list(tx, 'calls')).find((c) => c.data.jobId === job.id),
        );
        if (!call) throw new Error('No prepared call found; review job and provider logs');
        let providerId = call.data.providerId || job.provider_id;
        if (!providerId) {
          const candidates = await vapi().calls.list(
            { limit: 100, phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID },
            { maxRetries: 0, timeoutInSeconds: 10 },
          );
          providerId = candidates.find((c) => c.name === `wt-${call.id}`)?.id;
        }
        if (!providerId)
          throw new Error(
            'No matching call in the 100 most recent provider records. Review Vapi logs before any new action.',
          );
        const remote = await vapi().calls.get(
          { id: providerId },
          { maxRetries: 0, timeoutInSeconds: 10 },
        );
        return NextResponse.json(
          await tenant(ctx, async (tx) => {
            await patch(tx, 'calls', call.id, { providerId });
            if (remote.status !== 'ended')
              await applyCallEvent(
                tx,
                call,
                { type: 'status-update', status: remote.status },
                `reconcile:${providerId}:${remote.status}`,
              );
            if (remote.status === 'ended')
              await applyCallEvent(
                tx,
                call,
                { ...remote, type: 'end-of-call-report' },
                `reconcile:${providerId}:ended`,
              );
            await tx`update jobs set state='succeeded',provider_id=${providerId},error='Matched existing provider call; no new call placed' where id=${job.id} and org_id=${ctx.orgId}`;
            return { status: 'existing provider call reconciled' };
          }),
        );
      }
      throw new Error(
        'This messaging provider requires manual acceptance reconciliation; no paid retry is permitted',
      );
    }
    if (input.action === 'ingestWebsite') {
      writeAccess(ctx, true);
      const content = await ingestWebsite(input.url);
      return NextResponse.json(
        await tenant(ctx, (tx) =>
          insert(tx, 'knowledge_sources', {
            title: new URL(input.url).hostname,
            url: input.url,
            content,
            status: 'Draft',
            note: 'Untrusted website import; review before approval',
          }),
        ),
      );
    }
    if (input.action === 'publishVapi') {
      writeAccess(ctx, true);
      if (mode() === 'demo') throw new Error('Vapi publishing requires configured test/live mode');
      const agent = await tenant(ctx, (tx) => get(tx, 'agent_versions', input.id));
      const config = agentConfigSchema.parse(agent.data);
      const assistants: Record<string, string> = {};
      for (const type of ['cold', 'enquiry'] as const) {
        const r = await publishAssistant(config, type);
        assistants[type] = r.id;
      }
      return NextResponse.json(
        await tenant(ctx, async (tx) => {
          const s = await settings(tx);
          return patch(tx, 'settings', s.id, {
            assistants: { ...(s.data.assistants || {}), [agent.id]: assistants },
          });
        }),
      );
    }
    if (input.action === 'slots') {
      if (mode() === 'demo' || !readiness().find((x) => x.capability === 'calendar')?.ready)
        return NextResponse.json({
          status: 'Calendar not connected; create a pending meeting request',
          slots: [],
        });
      return NextResponse.json({
        status: 'Connected calendar availability · SGT',
        slots: await availableSlots(),
      });
    }
    if (input.action === 'changeRole') {
      writeAccess(ctx, true);
      if (!['admin', 'sales', 'viewer'].includes(input.role)) throw new Error('Invalid role');
      if (input.userId === ctx.userId) throw new Error('Ask another admin to change your role');
      await sql`update memberships set role=${input.role} where org_id=${ctx.orgId} and user_id=${input.userId}`;
      await insertAccessAudit(ctx, 'membership.role_changed');
      return NextResponse.json({ ok: true });
    }
    const result = await tenant(ctx, (tx) => action(ctx, tx, input));
    return NextResponse.json(result ?? { ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Action failed' },
      { status: errorStatus(e) },
    );
  }
}
