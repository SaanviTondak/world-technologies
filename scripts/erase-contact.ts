import { sql, tenant, get, list, insert, lockOrg } from '../lib/db';
import { demoContext, type Context } from '../lib/types';
import { mode, required } from '../lib/config';
import { suppress } from '../lib/domain';
import { vapi, deleteCalendarEvent } from '../lib/providers';
import twilio from 'twilio';
import { z } from 'zod';
const id = z.uuid().parse(process.argv[2]);
const apply = process.argv.includes('--apply');
const ctx: Context =
  mode() === 'demo'
    ? demoContext
    : {
        orgId: required('WORKSPACE_ORG_ID'),
        userId: required('RETENTION_OPERATOR_USER_ID'),
        role: 'admin',
      };
if (mode() !== 'demo') {
  const [m] =
    await sql`select role from memberships where org_id=${ctx.orgId} and user_id=${ctx.userId}`;
  if (m?.role !== 'admin') throw new Error('Admin operator membership required');
}
const plan = await tenant(ctx, async (tx) => {
  await get(tx, 'contacts', id);
  const records = [];
  for (const table of ['calls', 'messages', 'meetings'] as const)
    for (const r of await list(tx, table, id))
      records.push({
        table,
        id: r.id,
        status: r.data.status,
        providerId: r.data.providerId,
        simulated: r.data.simulated,
        channel: r.data.channel,
      });
  return records;
});
if (!apply) {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        contactId: id,
        records: plan,
        note: 'No changes. Use --apply after reviewing provider copies and active work.',
      },
      null,
      2,
    ),
  );
  await sql.end();
  process.exit(0);
}
await tenant(ctx, async (tx) => {
  await lockOrg(tx);
  await suppress(
    tx,
    await get(tx, 'contacts', id),
    'Erasure requested; prevent re-import outreach',
  );
});
const results: { recordId: string; status: string; reason?: string }[] = [];
let blocked = false;
for (const r of plan) {
  try {
    if (r.table === 'calls' && !['ended', 'failed'].includes(r.status))
      throw new Error('Active or ambiguous call must finish/reconcile first');
    if (!r.simulated && r.providerId) {
      if (mode() === 'demo') throw new Error('Live provider identity in demo; review manually');
      if (!process.argv.includes('--providers'))
        throw new Error('Provider deletion needs --providers');
      if (r.table === 'calls')
        await vapi().calls.delete({ id: r.providerId }, { maxRetries: 0, timeoutInSeconds: 15 });
      else if (r.table === 'meetings') await deleteCalendarEvent(r.providerId);
      else if (r.channel === 'sms')
        await twilio(required('TWILIO_ACCOUNT_SID'), required('TWILIO_AUTH_TOKEN'), {
          autoRetry: false,
        })
          .messages(r.providerId)
          .remove();
      else if (!process.argv.includes('--email-copies-reviewed'))
        throw new Error(
          'Resend email copies require manual deletion review; --email-copies-reviewed is an operator attestation, not an API deletion',
        );
    }
    results.push({
      recordId: r.id,
      status:
        r.providerId && !r.simulated
          ? 'Provider deletion request accepted or manual email erasure attested'
          : 'No remote copy recorded',
    });
  } catch (e) {
    if (
      (e as { statusCode?: number; status?: number }).statusCode === 404 ||
      (e as { status?: number }).status === 404
    ) {
      results.push({ recordId: r.id, status: 'Provider resource already absent' });
      continue;
    }
    blocked = true;
    results.push({
      recordId: r.id,
      status: 'blocked',
      reason: e instanceof Error ? e.message : 'Provider deletion failed',
    });
  }
}
if (!blocked)
  await tenant(ctx, async (tx) => {
    await lockOrg(tx);
    await tx`update suppressions set contact_id=null where org_id=${ctx.orgId} and contact_id=${id}`;
    await tx`delete from contacts where org_id=${ctx.orgId} and id=${id}`;
    await insert(tx, 'audit_entries', {
      action: 'contact.erased',
      recordId: id,
      providerSteps: results,
      suppressionRetained: true,
      vendorBackupsNotVerified: true,
    });
  });
else
  await tenant(ctx, (tx) =>
    insert(
      tx,
      'audit_entries',
      { action: 'contact.erasure_blocked', recordId: id, providerSteps: results },
      id,
    ),
  );
console.log(
  JSON.stringify(
    {
      contactId: id,
      localErased: !blocked,
      results,
      note: 'Minimal suppression is retained. Vendor backups/billing retention are not certified deleted.',
    },
    null,
    2,
  ),
);
await sql.end();
if (blocked) process.exitCode = 1;
