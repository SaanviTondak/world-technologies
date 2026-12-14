import { NextRequest, NextResponse } from 'next/server';
import { context, errorStatus } from '@/lib/auth';
import { tenant, get, sql } from '@/lib/db';
import { vapi } from '@/lib/providers';
import { safeFetch } from '@/lib/ingestion';
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await context(req);
    const { id } = await params;
    const call = await tenant(ctx, (tx) => get(tx, 'calls', id));
    await sql`insert into audit_entries(org_id,data) values(${ctx.orgId},${sql.json({ action: 'recording.access', recordId: id, actor: ctx.userId })})`;
    if (call.data.simulated || !call.data.providerId)
      return NextResponse.json({ error: 'Simulated recording unavailable' }, { status: 404 });
    const remote = await vapi().calls.get(
      { id: call.data.providerId },
      { maxRetries: 0, timeoutInSeconds: 10 },
    );
    const url = remote.artifact?.recordingUrl;
    if (!url)
      return NextResponse.json(
        { error: 'Recording disabled, unavailable or expired at provider' },
        { status: 404 },
      );
    const { body, type } = await safeFetch(url, 100_000_000, ['audio/']);
    return new NextResponse(new Uint8Array(body), {
      headers: { 'Content-Type': type, 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Recording unavailable' },
      { status: errorStatus(e) },
    );
  }
}
