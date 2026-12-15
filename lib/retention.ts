import { sql, tenant, list, insert, writeAccess } from './db';
import { type Context, type Table } from './types';
import { mode, required } from './config';
import { vapi } from './providers';
import twilio from 'twilio';
/** Redact expired content only after supported provider requests succeed. Minimal suppression remains. */
export async function retentionPlan(ctx: Context) {
  return tenant(ctx, async (tx) => {
    const s = (await list(tx, 'settings'))[0]?.data;
    const before = Date.now() - (s?.retentionDays || 90) * 86400000;
    const records = [];
    for (const table of ['calls', 'messages', 'audit_entries', 'prospects'] as Table[])
      for (const r of await list(tx, table))
        if (
          new Date(r.created_at).getTime() < before &&
          !r.data.retentionRedacted &&
          !(table === 'prospects' && r.contact_id)
        )
          records.push({
            table,
            id: r.id,
            providerId: r.data.providerId,
            channel: r.data.channel,
            simulated: r.data.simulated,
          });
    return records;
  });
}
export async function redactExpired(ctx: Context, providers = false) {
  writeAccess(ctx, true);
  const plan = await retentionPlan(ctx);
  const result = [];
  for (const r of plan) {
    let remote = 'No provider copy recorded';
    try {
      if (!r.simulated && r.providerId) {
        if (mode() === 'demo') throw new Error('Cannot delete live provider copies from demo');
        if (!providers)
          throw new Error(
            'Provider deletion needs --providers. Local data retained for reconciliation.',
          );
        if (r.table === 'calls') {
          await vapi().calls.delete({ id: r.providerId }, { maxRetries: 0, timeoutInSeconds: 15 });
          remote =
            'Vapi deletion request accepted; vendor backups/billing retention remain subject to provider policy';
        } else if (r.channel === 'sms') {
          await twilio(required('TWILIO_ACCOUNT_SID'), required('TWILIO_AUTH_TOKEN'), {
            autoRetry: false,
          })
            .messages(r.providerId)
            .remove();
          remote =
            'Twilio message deletion accepted; vendor backups/billing retention remain subject to provider policy';
        } else
          throw new Error(
            'Resend email-copy deletion is a manual provider action; no deletion success claimed. Local content retained.',
          );
      }
      if (r.table === 'prospects') {
        await tenant(ctx, async (tx) => {
          const [p] =
            await tx`select * from prospects where id=${r.id} and org_id=${ctx.orgId} for update`;
          if (!p || p.contact_id) return;
          if (['Rejected', 'Suppressed'].includes(p.data.status))
            await tx`update prospects set data=${sql.json({ host: p.data.host, status: p.data.status, reason: 'Minimal domain exclusion retained after evidence expiry', simulated: p.data.simulated, retentionRedacted: true })} where id=${r.id} and org_id=${ctx.orgId}`;
          else await tx`delete from prospects where id=${r.id} and org_id=${ctx.orgId}`;
          await tx`update audit_entries set data=(data-'before'-'after')||'{"retentionRedacted":true}'::jsonb where org_id=${ctx.orgId} and data->>'recordId'=${r.id}`;
          await insert(tx, 'audit_entries', {
            action: 'discovery.evidence-expired',
            recordId: r.id,
          });
        });
        result.push({ id: r.id, status: 'redacted', remote });
        continue;
      }
      await sql.begin(async (tx) => {
        await tx`update ${sql(r.table)} set data=jsonb_build_object('retentionRedacted',true,'redactedAt',now(),'remoteDeletion',${remote}::text) where org_id=${ctx.orgId} and id=${r.id}`;
        await tx`update audit_entries set data=(data-'before'-'after')||'{"retentionRedacted":true}'::jsonb where org_id=${ctx.orgId} and data->>'recordId'=${r.id}`;
        if (r.table === 'calls')
          await tx`update call_events set data=jsonb_build_object('callId',${r.id}::text,'retentionRedacted',true) where org_id=${ctx.orgId} and data->>'callId'=${r.id}`;
        await tx`insert into audit_entries(org_id,data) values(${ctx.orgId},${sql.json({ action: 'retention.redacted', recordId: r.id, table: r.table, remoteDeletion: remote })})`;
      });
      result.push({ id: r.id, status: 'redacted', remote });
    } catch (e) {
      result.push({
        id: r.id,
        status: 'blocked',
        reason: e instanceof Error ? e.message : 'Deletion failed',
      });
    }
  }
  return result;
}
export async function deleteDemoContact(ctx: Context, id: string) {
  if (mode() !== 'demo')
    throw new Error(
      'Live contact erasure requires provider-copy review using the retention procedure in README.md',
    );
  await tenant(ctx, async (tx) => {
    const [lead] = await tx`select * from contacts where id=${id} and org_id=${ctx.orgId}`;
    if (!lead) throw new Error('Contact not found');
    await tx`update suppressions set contact_id=null where contact_id=${id} and org_id=${ctx.orgId}`;
    await tx`delete from contacts where id=${id} and org_id=${ctx.orgId}`;
    await insert(tx, 'audit_entries', {
      action: 'contact.deleted',
      recordId: id,
      suppressionRetained: true,
    });
  });
}
