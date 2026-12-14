import { sql } from '../lib/db';
import { mode, required } from '../lib/config';
import { demoContext, type Context } from '../lib/types';
import { retentionPlan, redactExpired } from '../lib/retention';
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
  if (m?.role !== 'admin') throw new Error('Retention operator must be an admin');
}
const apply = process.argv.includes('--apply');
const result = apply
  ? await redactExpired(ctx, process.argv.includes('--providers'))
  : await retentionPlan(ctx);
console.log(JSON.stringify({ mode: mode(), dryRun: !apply, result }, null, 2));
await sql.end();
