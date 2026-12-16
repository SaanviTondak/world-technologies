import { NextRequest, NextResponse } from 'next/server';
import { context, mutationOrigin, limitedBody, rateLimit, errorStatus } from '@/lib/auth';
import { createVoiceTestSession, voiceTestOptions, voiceTestResult } from '@/lib/voice-test';
import { mode } from '@/lib/config';
export const dynamic = 'force-dynamic';

const fail = (e: unknown) =>
  NextResponse.json(
    { error: e instanceof Error ? e.message : 'Browser voice test failed' },
    { status: errorStatus(e), headers: { 'Cache-Control': 'no-store' } },
  );

export async function GET(req: NextRequest) {
  try {
    if (mode() === 'demo')
      return NextResponse.json({ mode: 'demo' }, { headers: { 'Cache-Control': 'no-store' } });
    const ctx = await context(req);
    await rateLimit(`read:${ctx.orgId}:${ctx.userId}`, 240);
    const session = req.nextUrl.searchParams.get('session');
    return NextResponse.json(
      session ? await voiceTestResult(ctx, session) : await voiceTestOptions(ctx),
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    mutationOrigin(req);
    const ctx = await context(req);
    await rateLimit(`voice-test:${ctx.orgId}:${ctx.userId}`, 10);
    const body = JSON.parse(await limitedBody(req, 20_000));
    return NextResponse.json(await createVoiceTestSession(ctx, body), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return fail(e);
  }
}
