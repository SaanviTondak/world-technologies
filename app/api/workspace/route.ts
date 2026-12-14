import { NextRequest, NextResponse } from 'next/server';
import { context, mutationOrigin, limitedBody, rateLimit, errorStatus } from '@/lib/auth';
import { sql, tenant, list, insert, patch, get, writeAccess } from '@/lib/db';
import { tables } from '@/lib/types';
import { action, settings } from '@/lib/domain';
import { readiness, mode } from '@/lib/config';
import { csvExport } from '@/lib/validation';
import { ingestWebsite } from '@/lib/ingestion';
import { publishAssistant, availableSlots } from '@/lib/providers';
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
      for (const table of tables) data[table] = await list(tx, table);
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
