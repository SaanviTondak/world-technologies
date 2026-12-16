import { type Data, type Context, type Entity } from './types';
import { sql, tenant, get, insert, patch, list, lockOrg, type Tx } from './db';
import { required, mode } from './config';
import { applyCallEvent, incomingReply, eventHash } from './domain';
import { executeTool } from './tools';
import { resend, reconcileCall } from './providers';
import { bindWebTestCall } from './voice-test';
import { type Vapi } from '@vapi-ai/server-sdk';
import { equalSecret } from './auth';
import twilio from 'twilio';
export function verifyVapi(auth: string | null) {
  const secret = required('VAPI_WEBHOOK_SECRET');
  if (secret.length < 32 || !equalSecret(auth || '', `Bearer ${secret}`))
    throw new Error('Webhook authentication failed');
}
export function verifyTwilio(
  signature: string | null,
  url: string,
  params: Record<string, string>,
) {
  if (!signature || !twilio.validateRequest(required('TWILIO_AUTH_TOKEN'), signature, url, params))
    throw new Error('Webhook authentication failed');
}
export function verifyResend(raw: string, headers: Headers) {
  return resend().webhooks.verify({
    payload: raw,
    headers: {
      id: headers.get('svix-id') || '',
      timestamp: headers.get('svix-timestamp') || '',
      signature: headers.get('svix-signature') || '',
    },
    webhookSecret: required('RESEND_WEBHOOK_SECRET'),
  });
}
export async function webhook(provider: string, payload: Data, receiptKey?: string) {
  if (mode() === 'demo') throw new Error('Public provider webhooks are disabled in demo mode');
  const orgId = required('WORKSPACE_ORG_ID');
  const ctx: Context = { orgId, userId: '10000000-0000-4000-8000-000000000004', role: 'admin' };
  const key = receiptKey || eventHash(payload);
  // Browser (web) calls carry no phone-number identity. Fetch the call from Vapi with the
  // private key BEFORE taking database locks; binding then trusts only that provider copy.
  let remoteWebCall: Vapi.Call | undefined;
  const pc = payload.message?.call;
  if (
    provider === 'vapi' &&
    mode() === 'test' &&
    pc?.type === 'webCall' &&
    typeof pc.id === 'string' &&
    !pc.phoneNumberId
  ) {
    const bound = await tenant(ctx, (tx) => callByProviderId(tx, pc.id));
    if (!bound) remoteWebCall = await reconcileCall(pc.id).catch(() => undefined);
  }
  // Receipt and effects commit atomically; retries wait for advisory lock and return cached responses.
  return tenant(ctx, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${provider + ':' + key},0))`;
    const [existing] =
      await tx`select response from webhook_receipts where provider=${provider} and event_key=${key}`;
    if (existing) return existing.response;
    const response = await (async () => {
      await lockOrg(tx);
      const [org] = await tx`select mode from organisations where id=${orgId}`;
      if (org?.mode !== mode()) throw new Error('Organisation mode mismatch');
      if (provider === 'vapi') {
        const m = payload.message;
        if (!m?.call?.id || typeof m.type !== 'string') throw new Error('Invalid Vapi event');
        const phoneNumberId = m.call.phoneNumberId || m.phoneNumber?.id;
        if (phoneNumberId && phoneNumberId !== required('VAPI_PHONE_NUMBER_ID'))
          throw new Error('Phone number is not assigned to this workspace');
        let call = await callByProviderId(tx, m.call.id);
        if (!call && typeof m.call.name === 'string' && /^wt-[0-9a-f-]{36}$/.test(m.call.name)) {
          const candidate = await get(tx, 'calls', m.call.name.slice(3));
          if (!candidate.data.providerId || candidate.data.providerId === m.call.id) {
            call = await patch(tx, 'calls', candidate.id, { providerId: m.call.id });
          }
        }
        if (!call && remoteWebCall && remoteWebCall.id === m.call.id)
          call = await bindWebTestCall(tx, remoteWebCall);
        if (!call && !phoneNumberId)
          throw new Error('Unbound call lacks workspace number identity');
        if (!call && m.call.type === 'inboundPhoneCall') {
          const phone = m.call.customer?.number || m.customer?.number;
          const contacts = (await list(tx, 'contacts')).filter((x) => x.data.phone === phone);
          let lead = contacts.length === 1 ? contacts[0] : undefined;
          if (!lead)
            lead = await insert(tx, 'contacts', {
              company: 'Inbound enquiry · review required',
              name: 'Unidentified caller',
              phone: typeof phone === 'string' ? phone : '',
              email: '',
              source: 'Inbound callback',
              stage: 'New',
              basis: 'Inbound caller initiated contact; review channel preference',
              voicePermission: false,
              emailPermission: false,
              smsPermission: false,
              demo: false,
              owner: 'Unassigned',
            });
          call = await insert(
            tx,
            'calls',
            {
              providerId: m.call.id,
              status: 'ringing',
              direction: 'inbound',
              simulated: false,
              humanContact: null,
              providerConnected: null,
            },
            lead.id,
          );
        }
        if (!call) throw new Error('Call is not bound to a server-owned contact');
        if (m.type === 'tool-calls') {
          const results = [];
          for (const tool of (m.toolCallList || []).slice(0, 10)) {
            try {
              results.push({
                name: tool.function?.name,
                toolCallId: tool.id,
                result: JSON.stringify(await executeTool(tx, call, tool)),
              });
            } catch (e) {
              results.push({
                name: tool.function?.name,
                toolCallId: tool.id,
                result: JSON.stringify({
                  status: 'error',
                  message: e instanceof Error ? e.message : 'Tool failed; request staff callback',
                }),
              });
            }
          }
          return { results };
        }
        await applyCallEvent(tx, call, m, key);
        return { ok: true };
      }
      if (provider === 'resend') {
        if (payload.type === 'email.received') {
          const r = await resend().emails.receiving.get(payload.data.email_id);
          if (r.error || !r.data)
            throw new Error('Unable to retrieve received email; retry webhook');
          const email = r.data;
          const to = email.to || [];
          const leadId = to.map((x) => x.match(/^reply\+([0-9a-f-]{36})@/i)?.[1]).find(Boolean);
          if (!leadId) return { ignored: 'No workspace reply route' };
          const lead = await get(tx, 'contacts', leadId);
          await incomingReply(
            tx,
            lead,
            'email',
            email.text || '[Email reply received. Plain text unavailable; review in Resend.]',
            payload.data.email_id,
          );
          return { ok: true };
        }
        const message = (await list(tx, 'messages')).find(
          (x) => x.data.providerId === payload.data?.email_id,
        );
        if (!message) return { ignored: 'Unknown message' };
        const status: Record<string, string> = {
          'email.sent': 'sent',
          'email.delivered': 'delivered',
          'email.bounced': 'failed',
          'email.failed': 'failed',
          'email.complained': 'complained',
          'email.delivery_delayed': 'delayed',
        };
        if (status[payload.type]) {
          const terminal = ['delivered', 'failed', 'complained'];
          if (
            !terminal.includes(message.data.status) ||
            ['email.bounced', 'email.failed', 'email.complained'].includes(payload.type)
          )
            await patch(tx, 'messages', message.id, {
              status: status[payload.type],
              deliveryError: payload.data?.bounce?.message || payload.data?.failed?.reason || null,
            });
          if (['email.bounced', 'email.complained'].includes(payload.type)) {
            const lead = await get(tx, 'contacts', message.contact_id!);
            await patch(tx, 'contacts', lead.id, { emailPermission: false });
          }
        }
        return { ok: true };
      }
      if (provider === 'twilio') {
        if (payload.AccountSid !== required('TWILIO_ACCOUNT_SID'))
          throw new Error('Unexpected Twilio account');
        if (payload.Body !== undefined) {
          if (process.env.TWILIO_SMS_TWO_WAY !== 'true')
            return { ignored: 'One-way sender does not support replies' };
          if (payload.To !== required('TWILIO_SMS_FROM'))
            throw new Error('SMS destination does not belong to workspace');
          const leads = (await list(tx, 'contacts')).filter((x) => x.data.phone === payload.From);
          if (leads.length !== 1)
            return { ignored: 'Ambiguous or unknown SMS sender; review provider inbox' };
          await incomingReply(tx, leads[0], 'sms', String(payload.Body), payload.MessageSid);
          return { ok: true };
        }
        const message = (await list(tx, 'messages')).find(
          (x) => x.data.providerId === payload.MessageSid,
        );
        if (!message) return { ignored: 'Unknown message' };
        const rank: Record<string, number> = {
          queued: 0,
          sending: 1,
          sent: 2,
          delivered: 3,
          undelivered: 4,
          failed: 4,
        };
        if ((rank[payload.MessageStatus] ?? -1) >= (rank[message.data.status] ?? -1))
          await patch(tx, 'messages', message.id, {
            status: payload.MessageStatus,
            deliveryError: payload.ErrorCode || null,
          });
        return { ok: true };
      }
      throw new Error('Unknown webhook provider');
    })();
    await tx`insert into webhook_receipts(provider,event_key,org_id,response) values(${provider},${key},${orgId},${sql.json(response)})`;
    return response;
  });
}
async function callByProviderId(tx: Tx, providerId: string) {
  const [row] =
    await tx`select * from calls where org_id=current_setting('app.org_id')::uuid and data->>'providerId'=${providerId}`;
  return row as Entity | undefined;
}
