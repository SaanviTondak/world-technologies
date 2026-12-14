import { randomUUID } from 'node:crypto';
import { sql, tenant, insert } from '../lib/db';
import { mode, required } from '../lib/config';
import { defaultAgent } from '../lib/agent';
if (mode() === 'demo')
  throw new Error('Use APP_MODE=test or live with a separate database/organisation');
const userId = required('INITIAL_ADMIN_USER_ID');
const email = required('INITIAL_ADMIN_EMAIL');
const orgId = process.env.WORKSPACE_ORG_ID || randomUUID();
await sql.begin(async (tx) => {
  await tx`insert into organisations(id,name,mode) values(${orgId},'World Technologies',${mode()}) on conflict do nothing`;
  const [org] = await tx`select mode from organisations where id=${orgId}`;
  if (org.mode !== mode()) throw new Error('Organisation mode mismatch');
  await tx`insert into memberships(org_id,user_id,role,email) values(${orgId},${userId},'admin',${email}) on conflict do nothing`;
});
await tenant({ orgId, userId, role: 'admin' }, async (tx) => {
  if (!(await tx`select 1 from settings where org_id=${orgId}`).length)
    await insert(tx, 'settings', {
      businessName: 'World Technologies',
      stopOutreach: true,
      activated: false,
      concurrency: 1,
      budgetUsd: 50,
      estimatedMinuteUsd: 0.2,
      estimatedSmsUsd: 0.1,
      estimatedEmailUsd: 0.002,
      assumptionsDate: '2026-12-14',
      cooldownHours: 48,
      retentionDays: 90,
      startHour: 9,
      endHour: 18,
      weekdays: [1, 2, 3, 4, 5],
      timezone: 'Asia/Singapore',
      exclusionDates: [],
      smsTwoWay: false,
    });
  if (!(await tx`select 1 from agent_versions where org_id=${orgId}`).length)
    await insert(tx, 'agent_versions', {
      ...defaultAgent,
      version: 1,
      published: true,
      reviewedAt: new Date().toISOString(),
    });
});
console.log(
  'Workspace initialised. Set WORKSPACE_ORG_ID=' +
    orgId +
    ' in the app AND worker environment. Outreach remains disabled.',
);
await sql.end();
