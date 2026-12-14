import { NextRequest, NextResponse } from 'next/server';
import {
  context,
  mutationOrigin,
  supabaseAuth,
  rateLimit,
  limitedBody,
  errorStatus,
} from '@/lib/auth';
import { mode } from '@/lib/config';
import { z } from 'zod';
export async function GET(req: NextRequest) {
  try {
    return NextResponse.json({ user: await context(req), mode: mode() });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Authentication failed' },
      { status: 401 },
    );
  }
}
export async function POST(req: NextRequest) {
  try {
    mutationOrigin(req);
    await rateLimit('login:' + req.headers.get('x-forwarded-for'), 10);
    if (mode() === 'demo') return NextResponse.json({ ok: true });
    const d = z
      .object({ email: z.email(), password: z.string().min(1).max(300) })
      .parse(JSON.parse(await limitedBody(req, 5000)));
    const { data, error } = await supabaseAuth().auth.signInWithPassword(d);
    if (error || !data.session) throw new Error('Unauthenticated: invalid credentials');
    const res = NextResponse.json({ ok: true });
    res.cookies.set('wt-access', data.session.access_token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: data.session.expires_in,
      path: '/',
    });
    return res;
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Sign in failed' },
      { status: errorStatus(e) },
    );
  }
}
export async function DELETE(req: NextRequest) {
  try {
    mutationOrigin(req);
    const res = NextResponse.json({ ok: true });
    res.cookies.delete('wt-access');
    return res;
  } catch {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }
}
