import { sql } from '../lib/db';
import { required } from '../lib/config';
const [userId, email, role = 'sales'] = process.argv.slice(2);
if (!userId || !email || !['admin', 'sales', 'viewer'].includes(role))
  throw new Error('Usage: npm run member:add -- SUPABASE_USER_UUID EMAIL admin|sales|viewer');
await sql`insert into memberships(org_id,user_id,email,role) values(${required('WORKSPACE_ORG_ID')},${userId},${email},${role}) on conflict(org_id,user_id) do update set email=excluded.email,role=excluded.role`;
console.log('Membership saved. Account must already exist in Supabase Auth.');
await sql.end();
