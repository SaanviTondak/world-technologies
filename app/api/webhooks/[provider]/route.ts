import { NextRequest, NextResponse } from 'next/server';
import { verifyVapi, verifyTwilio, verifyResend, webhook } from '@/lib/webhooks';
import { limitedBody } from '@/lib/auth';
import { required, mode } from '@/lib/config';
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  try {
    if (mode() === 'demo')
      return NextResponse.json({ error: 'Provider webhooks disabled in demo' }, { status: 403 });
    const { provider } = await params;
    const raw = await limitedBody(req, 2_000_000);
    let body;
    let key;
    if (provider === 'vapi') {
      verifyVapi(req.headers.get('authorization'));
      body = JSON.parse(raw);
    } else if (provider === 'resend') {
      body = verifyResend(raw, req.headers);
      key = req.headers.get('svix-id') || undefined;
    } else if (provider === 'twilio') {
      body = Object.fromEntries(new URLSearchParams(raw));
      verifyTwilio(
        req.headers.get('x-twilio-signature'),
        required('APP_URL') + '/api/webhooks/twilio',
        body,
      );
      key = body.MessageSid + ':' + (body.MessageStatus || 'inbound');
    } else return NextResponse.json({ error: 'Unknown provider' }, { status: 404 });
    const response = await webhook(provider, body, key);
    return provider === 'twilio'
      ? new NextResponse('<Response/>', { headers: { 'Content-Type': 'text/xml' } })
      : NextResponse.json(response);
  } catch (e) {
    const auth = /authenticat|signature|secret|key|token/i.test(
      e instanceof Error ? e.message : '',
    );
    return NextResponse.json(
      {
        error: auth
          ? 'Webhook authentication failed'
          : 'Webhook processing failed; event was not acknowledged',
      },
      { status: auth ? 401 : 503 },
    );
  }
}
