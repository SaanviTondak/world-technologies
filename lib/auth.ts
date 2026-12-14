import { createClient } from '@supabase/supabase-js';
import { type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { sql } from './db';
import { mode, required } from './config';
import { demoContext, type Context } from './types';
export const supabaseAuth = () =>
  createClient(required('NEXT_PUBLIC_SUPABASE_URL'), required('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
export function equalSecret(actual: string, expected: string) {
  const a = Buffer.from(actual),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function demoHost(req: NextRequest) {
  const host = req.headers.get('host')?.split(':')[0];
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host || ''))
    throw new Error('Demo is local-only. Use authenticated test/live mode for hosting.');
}
export async function context(req: NextRequest): Promise<Context> {
  if (mode() === 'demo') {
    demoHost(req);
    return demoContext;
  }
  const token = req.cookies.get('wt-access')?.value;
  if (!token) throw new Error('Unauthenticated');
  const { data, error } = await supabaseAuth().auth.getUser(token);
  if (error || !data.user) throw new Error('Unauthenticated: sign in again');
  const rows =
    await sql`select m.org_id,m.user_id,m.role from memberships m join organisations o on o.id=m.org_id where m.user_id=${data.user.id} and m.org_id=${required('WORKSPACE_ORG_ID')} and o.mode=${mode()}`;
  if (!rows[0]) throw new Error('Permission denied: no organisation membership');
  return { orgId: rows[0].org_id, userId: data.user.id, role: rows[0].role };
}
export function mutationOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  const expected = process.env.APP_URL || 'http://127.0.0.1:3000';
  if (origin !== new URL(expected).origin)
    throw new Error('Permission denied: invalid request origin');
}
export async function rateLimit(key: string, max = 120) {
  const [r] =
    await sql`insert into rate_limits(key,hits,expires_at) values(${key},1,now()+interval '1 minute') on conflict(key) do update set hits=case when rate_limits.expires_at<now() then 1 else rate_limits.hits+1 end,expires_at=case when rate_limits.expires_at<now() then now()+interval '1 minute' else rate_limits.expires_at end returning hits`;
  if (r.hits > max) throw new Error('Rate limit exceeded; retry in one minute');
}
export async function limitedBody(req: Request, max = 1_100_000) {
  if (Number(req.headers.get('content-length')) > max)
    throw new Error('Request exceeds size limit');
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Error('Request exceeds size limit');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export function errorStatus(error: unknown) {
  const s = error instanceof Error ? error.message : '';
  return /Unauthenticated/.test(s)
    ? 401
    : /Permission denied|access denied|local-only/.test(s)
      ? 403
      : /Rate limit/.test(s)
        ? 429
        : 400;
}
