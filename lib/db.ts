import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { type Context, type Data, type Entity, type Table } from './types';
import { mode } from './config';
const globalDb = globalThis as unknown as { wtSql?: ReturnType<typeof postgres> };
export const sql = (globalDb.wtSql ||= postgres(
  process.env.DATABASE_URL ||
    (mode() === 'demo'
      ? 'postgres://postgres:local-demo-only@127.0.0.1:55432/postgres'
      : (() => {
          throw new Error('DATABASE_URL required outside demo');
        })()),
  { max: 10, idle_timeout: 10, connect_timeout: 5, transform: { undefined: null } },
));
export type Tx = any;
export async function tenant<T>(ctx: Context, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`set local role workspace_app`;
    await tx`select set_config('app.org_id',${ctx.orgId},true),set_config('app.user_id',${ctx.userId},true),set_config('app.role',${ctx.role},true)`;
    return fn(tx);
  }) as Promise<T>;
}
export async function list(tx: Tx, table: Table, contactId?: string): Promise<Entity[]> {
  return tx`select * from ${sql(table)} where org_id=current_setting('app.org_id')::uuid ${contactId ? sql`and contact_id=${contactId}` : sql``} order by created_at desc limit 5000`;
}
export async function get(tx: Tx, table: Table, id: string): Promise<Entity> {
  const [r] =
    await tx`select * from ${sql(table)} where org_id=current_setting('app.org_id')::uuid and id=${id}`;
  if (!r) throw new Error('Record not found or access denied');
  return r;
}
export async function insert(
  tx: Tx,
  table: Table,
  data: Data,
  contactId?: string,
  id = randomUUID(),
): Promise<Entity> {
  const [r] =
    await tx`insert into ${sql(table)} (id,org_id,contact_id,data) values (${id},current_setting('app.org_id')::uuid,${contactId || null},${sql.json(data)}) returning *`;
  return r;
}
export async function patch(tx: Tx, table: Table, id: string, data: Data): Promise<Entity> {
  const before = await get(tx, table, id);
  const [r] =
    await tx`update ${sql(table)} set data=data || ${sql.json(data)},updated_at=now() where org_id=current_setting('app.org_id')::uuid and id=${id} returning *`;
  if (table !== 'audit_entries')
    await insert(
      tx,
      'audit_entries',
      {
        action: `${table}.update`,
        recordId: id,
        actor: await actor(tx),
        before: before.data,
        after: r.data,
      },
      before.contact_id || undefined,
    );
  return r;
}
export async function actor(tx: Tx) {
  const [r] = await tx`select current_setting('app.user_id') as id`;
  return r.id;
}
export async function lockOrg(tx: Tx) {
  await tx`select pg_advisory_xact_lock(hashtextextended(current_setting('app.org_id'),0))`;
}
export function writeAccess(ctx: Context, admin = false) {
  if (ctx.role === 'viewer' || (admin && ctx.role !== 'admin'))
    throw new Error('Permission denied: ' + (admin ? 'admin' : 'sales or admin') + ' required');
}
