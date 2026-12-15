import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { equalSecret, limitedBody, errorStatus, rateLimit } from '@/lib/auth';
import { mode, required } from '@/lib/config';
import { tenant, patch, insert, lockOrg } from '@/lib/db';
import { createLead, eventHash } from '@/lib/domain';
import { policy } from '@/lib/autopilot';
const schema = z
  .object({
    eventId: z.string().min(1).max(150),
    lead: z.object({
      company: z.string().min(1),
      name: z.string().min(1),
      email: z.string().default(''),
      phone: z.string().default(''),
      service: z.string().default('Water treatment enquiry'),
      painPoints: z.string().default(''),
    }),
    request: z.object({
      voice: z.boolean().default(false),
      email: z.boolean().default(false),
      sms: z.boolean().default(false),
      evidence: z.string().min(10).max(500),
      at: z.iso.datetime({ offset: true }),
    }),
  })
  .strict();
export async function POST(req: NextRequest) {
  try {
    if (mode() === 'demo')
      return NextResponse.json({ error: 'External intake disabled in demo' }, { status: 403 });
    const secret = required('INTAKE_API_TOKEN');
    if (
      secret.length < 32 ||
      !equalSecret(req.headers.get('authorization') || '', `Bearer ${secret}`)
    )
      return NextResponse.json({ error: 'Intake authentication failed' }, { status: 401 });
    const orgId = required('WORKSPACE_ORG_ID'),
      source = required('INTAKE_SOURCE_NAME');
    await rateLimit(`intake:${orgId}`, 60);
    const body = schema.parse(JSON.parse(await limitedBody(req, 20000)));
    if (new Date(body.request.at) > new Date())
      throw new Error('Request timestamp cannot be in the future');
    const result = await tenant(
      { orgId, userId: '10000000-0000-4000-8000-000000000005', role: 'admin' },
      async (tx) => {
        await lockOrg(tx);
        const [org] = await tx`select mode from organisations where id=${orgId}`;
        if (org?.mode !== mode()) throw new Error('Organisation mode mismatch');
        const cfg = await policy(tx);
        if (!cfg || !cfg.sources.includes(source) || !cfg.enquirySources.includes(source))
          throw new Error('Intake source is not approved as an enquiry source');
        const key = eventHash({ source, event: body.eventId });
        const [prior] =
          await tx`select id from contacts where org_id=${orgId} and data->>'intakeEventKey'=${key}`;
        if (prior) return { id: prior.id, duplicate: true };
        const l = await createLead(tx, {
          ...body.lead,
          source,
          basis: body.request.evidence,
          voicePermission: body.request.voice,
          emailPermission: body.request.email,
          smsPermission: body.request.sms,
        });
        await patch(tx, 'contacts', l.id, {
          intakeEventKey: key,
          intakeReceivedAt: new Date().toISOString(),
        });
        await insert(
          tx,
          'channel_preferences',
          { source, request: body.request, eventId: body.eventId },
          l.id,
        );
        return { id: l.id, duplicate: false };
      },
    );
    return NextResponse.json(result, { status: 202 });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Intake failed' },
      { status: errorStatus(e) },
    );
  }
}
