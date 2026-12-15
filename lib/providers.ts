import { VapiClient, type Vapi } from '@vapi-ai/server-sdk';
import { Resend } from 'resend';
import twilio from 'twilio';
import { required, assertDestination } from './config';
import { assistantPayload, type defaultAgent } from './agent';
import { type Entity, type Data } from './types';
export const vapi = () => new VapiClient({ token: required('VAPI_API_KEY') });
export const resend = () => new Resend(required('RESEND_API_KEY'));
export async function publishAssistant(config: typeof defaultAgent, type: 'cold' | 'enquiry') {
  const body = assistantPayload(config, type, {
    url: required('APP_URL') + '/api/webhooks/vapi',
    credentialId: required('VAPI_SERVER_CREDENTIAL_ID'),
  });
  return vapi().assistants.create(body as unknown as Vapi.CreateAssistantDto, {
    maxRetries: 0,
    timeoutInSeconds: 15,
  });
}
export async function placeCall(
  lead: Entity,
  assistantId: string,
  callId: string,
  objective = 'Qualify the requirement and arrange the requested next step',
) {
  assertDestination(lead.data.phone);
  return vapi().calls.create(
    {
      assistantId,
      phoneNumberId: required('VAPI_PHONE_NUMBER_ID'),
      customer: { number: lead.data.phone },
      assistantOverrides: {
        variableValues: {
          outreachObjective: objective,
          leadContext: JSON.stringify({
            name: lead.data.name,
            company: lead.data.company,
            service: lead.data.service,
            source: lead.data.source,
            request: lead.data.painPoints || 'Not disclosed',
          }),
        },
      },
      name: `wt-${callId}`,
    },
    { maxRetries: 0, timeoutInSeconds: 20 },
  );
}
export async function sendEmail(message: Entity, lead: Entity) {
  assertDestination(lead.data.email);
  return resend().emails.send(
    {
      from: required('EMAIL_FROM'),
      to: lead.data.email,
      subject: message.data.subject || 'Requested information from World Technologies',
      text: message.data.body,
      replyTo: `reply+${lead.id}@${required('EMAIL_REPLY_DOMAIN')}`,
      headers: { 'X-Entity-Ref-ID': message.id },
    },
    { idempotencyKey: `message-${message.id}` },
  );
}
export async function sendSms(message: Entity, lead: Entity) {
  assertDestination(lead.data.phone);
  const client = twilio(required('TWILIO_ACCOUNT_SID'), required('TWILIO_AUTH_TOKEN'), {
    autoRetry: false,
    timeout: 20000,
  });
  return client.messages.create({
    from: required('TWILIO_SMS_FROM'),
    to: lead.data.phone,
    body: message.data.body + '\n' + required('SMS_OPTOUT_TEXT'),
    statusCallback: required('APP_URL') + '/api/webhooks/twilio',
  });
}
async function googleToken() {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: required('GOOGLE_CLIENT_ID'),
      client_secret: required('GOOGLE_CLIENT_SECRET'),
      refresh_token: required('GOOGLE_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('Google OAuth refresh failed; reconnect calendar');
  return (await r.json()).access_token as string;
}
async function google(path: string, body?: Data, method?: string) {
  const r = await fetch('https://www.googleapis.com/calendar/v3/' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: `Bearer ${await googleToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (r.status === 404) return null;
  if (r.status === 409) return { duplicate: true };
  if (!r.ok) throw new Error(`Google Calendar request failed (${r.status})`);
  return r.status === 204 ? {} : r.json();
}
export async function availableSlots(start = new Date(Date.now() + 86400000)) {
  const calendar = required('GOOGLE_CALENDAR_ID');
  const end = new Date(start.getTime() + 7 * 86400000);
  const result = await google('freeBusy', {
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
    timeZone: 'Asia/Singapore',
    items: [{ id: calendar }],
  });
  if (result?.calendars?.[calendar]?.errors) throw new Error('Calendar availability unavailable');
  const busy = result?.calendars?.[calendar]?.busy;
  if (!Array.isArray(busy)) throw new Error('Calendar availability unavailable');
  const { inWindow } = await import('./scheduling');
  const slots = [];
  let t = new Date(Math.ceil(start.getTime() / 1800000) * 1800000);
  while (t < end && slots.length < 12) {
    const e = new Date(t.getTime() + 1800000);
    if (inWindow(t) && !busy.some((b: Data) => new Date(b.start) < e && new Date(b.end) > t))
      slots.push({ start: t.toISOString(), end: e.toISOString() });
    t = e;
  }
  return slots;
}
export async function bookCalendar(meeting: Entity) {
  const path = `calendars/${encodeURIComponent(required('GOOGLE_CALENDAR_ID'))}/events`;
  const eventId = meeting.id.replaceAll('-', '');
  const existing = await google(`${path}/${eventId}`);
  if (existing?.status === 'cancelled')
    throw new Error('Calendar conflict: existing event was cancelled; staff review required');
  if (existing) return { id: existing.id || eventId, status: 'confirmed' };
  const slots = await availableSlots(new Date(meeting.data.start));
  if (!slots.some((x) => new Date(x.start).getTime() === new Date(meeting.data.start).getTime()))
    throw new Error('Calendar conflict: requested slot is unavailable');
  const result = await google(path + '?sendUpdates=none', {
    id: eventId,
    summary: `World Technologies · ${meeting.data.title}`,
    description: meeting.data.notes || 'Internal sales follow-up',
    start: { dateTime: meeting.data.start, timeZone: 'Asia/Singapore' },
    end: { dateTime: meeting.data.end, timeZone: 'Asia/Singapore' },
  });
  if (result.duplicate) {
    const check = await google(`${path}/${eventId}`);
    if (!check) throw new Error('Calendar reconciliation required');
  }
  return { id: result.id || eventId, status: 'confirmed' };
}
export async function reconcileCall(providerId: string) {
  return vapi().calls.get({ id: providerId }, { maxRetries: 0, timeoutInSeconds: 10 });
}
/** Resolve a fresh signed artifact redirect; never forward the private API key to storage. */
export async function recordingDownloadUrl(providerId: string) {
  const r = await fetch(
    `https://api.vapi.ai/call/${encodeURIComponent(providerId)}/mono-recording`,
    {
      headers: { Authorization: `Bearer ${required('VAPI_API_KEY')}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    },
  );
  if (r.status !== 302 || !r.headers.get('location'))
    throw new Error('Recording disabled, unavailable, or not retained at provider');
  return r.headers.get('location')!;
}
export async function deleteCalendarEvent(providerId: string) {
  await google(
    `calendars/${encodeURIComponent(required('GOOGLE_CALENDAR_ID'))}/events/${encodeURIComponent(providerId)}?sendUpdates=none`,
    undefined,
    'DELETE',
  );
}
/** Read-only recovery for an ambiguous insert; never creates a second event. */
export async function lookupCalendarEvent(meetingId: string) {
  const id = meetingId.replaceAll('-', '');
  const event = await google(
    `calendars/${encodeURIComponent(required('GOOGLE_CALENDAR_ID'))}/events/${id}`,
  );
  if (event?.status === 'cancelled') throw new Error('Calendar conflict: event was cancelled');
  return event?.id === id ? event : null;
}
