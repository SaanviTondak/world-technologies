import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { type Vapi } from '@vapi-ai/server-sdk';
import { type Context, type Entity } from './types';
import { tenant, insert, patch, writeAccess, lockOrg, type Tx } from './db';
import { mode, readiness, required } from './config';
import { settings } from './domain';
import { policy } from './autopilot';
import { vapi } from './providers';

/**
 * Browser voice test: a real Vapi web call (microphone + ElevenLabs voice, no carrier)
 * bound to a server-created, never-contactable role-play contact in the TEST workspace.
 *
 * Trust model: the browser only receives a short-lived public JWT restricted to the app
 * origin and one saved assistant. Binding never trusts browser input: the authenticated
 * webhook fetches the call from Vapi with the private key and checks the session variable,
 * assistant ID, call type and session expiry before any tool runs.
 */
export const SESSION_MINUTES = 10;
const DEFAULT_OBJECTIVE = 'Qualify the requirement and arrange the requested next step';

export const voiceTestInput = z
  .object({
    agentVersionId: z.uuid(),
    type: z.enum(['cold', 'enquiry']),
    company: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    service: z.string().trim().max(200).optional().default(''),
    request: z.string().trim().max(2000).optional().default(''),
  })
  .strict();

export function browserVoiceReadiness() {
  return readiness().find((x) => x.capability === 'voiceBrowser')!;
}

function assertAvailable(ctx: Context) {
  writeAccess(ctx, true);
  if (mode() !== 'test')
    throw new Error('Browser voice tests run only in the separate APP_MODE=test workspace');
  const r = browserVoiceReadiness();
  if (!r.ready) throw new Error('Setup required: ' + r.missing.join(', '));
}

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** HS256 public JWT per Vapi's documented contract; signed with the private key as copied. */
export function signPublicToken(
  privateKey: string,
  input: { orgId: string; origin: string; assistantId: string; ttlSeconds?: number },
  now = Date.now(),
) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      orgId: input.orgId,
      exp: Math.floor(now / 1000) + Math.min(input.ttlSeconds ?? 900, 3600),
      token: {
        tag: 'public',
        name: 'wt-browser-voice-test',
        restrictions: {
          enabled: true,
          allowedOrigins: [input.origin],
          allowedAssistantIds: [input.assistantId],
          allowTransientAssistant: false,
        },
      },
    }),
  );
  const signature = createHmac('sha256', privateKey).update(`${header}.${payload}`).digest();
  return `${header}.${payload}.${b64url(signature)}`;
}

export async function voiceTestOptions(ctx: Context) {
  return tenant(ctx, async (tx) => {
    const s = (await settings(tx)).data;
    const published = (s.assistants || {}) as Record<string, { cold?: string; enquiry?: string }>;
    const versions =
      await tx`select id,data->>'version' as version from agent_versions where org_id=current_setting('app.org_id')::uuid order by created_at desc limit 50`;
    return {
      mode: mode(),
      readiness: browserVoiceReadiness(),
      canStart: ctx.role === 'admin',
      versions: versions
        .filter((v: { id: string }) => published[v.id]?.cold || published[v.id]?.enquiry)
        .map((v: { id: string; version: string }) => ({
          id: v.id,
          version: v.version,
          types: (['cold', 'enquiry'] as const).filter((t) => published[v.id]?.[t]),
        })),
    };
  });
}

export async function createVoiceTestSession(ctx: Context, raw: unknown) {
  assertAvailable(ctx);
  const input = voiceTestInput.parse(raw);
  const assistantId = await tenant(ctx, async (tx) => {
    const s = (await settings(tx)).data;
    const id = s.assistants?.[input.agentVersionId]?.[input.type];
    if (!id) throw new Error('Publish this agent version to Vapi before testing it');
    return id as string;
  });
  // Read-only provider check: confirms the saved assistant exists in this Vapi account
  // and supplies the Vapi org ID the public JWT requires. No call is created here.
  const assistant = await vapi().assistants.get(
    { id: assistantId },
    { maxRetries: 0, timeoutInSeconds: 10 },
  );
  const session = await tenant(ctx, async (tx) => {
    await lockOrg(tx);
    const [active] =
      await tx`select id from calls where org_id=current_setting('app.org_id')::uuid and data->>'webTest'='true' and coalesce(data->>'finalized','false')<>'true' and (data->>'sessionExpiresAt')::timestamptz > now() - interval '15 minutes' limit 1`;
    if (active)
      throw new Error('Another browser test is in progress. End it or wait a few minutes.');
    const contact = await insert(tx, 'contacts', {
      company: input.company,
      name: input.name,
      service: input.service,
      painPoints: input.request,
      phone: '',
      email: '',
      source: 'Browser voice test',
      stage: 'New',
      owner: 'Unassigned',
      basis: 'Operator browser voice test with a role-play persona. Never contact.',
      voicePermission: false,
      emailPermission: false,
      smsPermission: false,
      voiceTest: true,
      demo: false,
    });
    const call = await insert(
      tx,
      'calls',
      {
        status: 'queued',
        direction: 'web-test',
        webTest: true,
        simulated: false,
        assistantId,
        assistantType: input.type,
        agentVersionId: input.agentVersionId,
        startedBy: ctx.userId,
        sessionExpiresAt: new Date(Date.now() + SESSION_MINUTES * 60000).toISOString(),
        humanContact: null,
        providerConnected: null,
      },
      contact.id,
    );
    const cfg = await policy(tx);
    return { contact, call, objective: cfg?.enabled ? cfg.objective : DEFAULT_OBJECTIVE };
  });
  return {
    sessionId: session.call.id,
    contactId: session.contact.id,
    assistantId,
    token: signPublicToken(required('VAPI_API_KEY'), {
      orgId: assistant.orgId,
      origin: new URL(required('APP_URL')).origin,
      assistantId,
    }),
    variableValues: {
      webTestSessionId: session.call.id,
      outreachObjective: session.objective,
      leadContext: JSON.stringify({
        name: input.name,
        company: input.company,
        service: input.service || 'Not disclosed',
        source: 'Browser voice test',
        request: input.request || 'Not disclosed',
      }),
    },
  };
}

/**
 * Binds an authenticated web-call webhook to its server-created test session.
 * `remote` must come from Vapi's API (private key), never from the webhook body alone.
 */
export async function bindWebTestCall(tx: Tx, remote: Vapi.Call): Promise<Entity | undefined> {
  if (mode() !== 'test' || remote.type !== 'webCall') return;
  const sid = remote.assistantOverrides?.variableValues?.webTestSessionId;
  if (typeof sid !== 'string' || !z.uuid().safeParse(sid).success) return;
  const [candidate] =
    await tx`select * from calls where org_id=current_setting('app.org_id')::uuid and id=${sid} for update`;
  if (!candidate?.data.webTest) return;
  if (candidate.data.assistantId !== remote.assistantId) return;
  if (candidate.data.providerId)
    return candidate.data.providerId === remote.id ? candidate : undefined;
  const startedAt = Date.parse(remote.createdAt);
  if (!(startedAt <= Date.parse(candidate.data.sessionExpiresAt))) return;
  return patch(tx, 'calls', candidate.id, { providerId: remote.id });
}

type Row = { data: Record<string, unknown> };
export async function voiceTestResult(ctx: Context, sessionId: string) {
  z.uuid().parse(sessionId);
  return tenant(ctx, async (tx) => {
    const [call] =
      await tx`select * from calls where org_id=current_setting('app.org_id')::uuid and id=${sessionId} and data->>'webTest'='true'`;
    if (!call) throw new Error('Record not found or access denied');
    const [contact] =
      await tx`select * from contacts where org_id=current_setting('app.org_id')::uuid and id=${call.contact_id}`;
    const tools: Row[] =
      await tx`select data from call_events where org_id=current_setting('app.org_id')::uuid and data->>'callId'=${call.id} and data ? 'toolCallId' order by created_at`;
    const tasks: Row[] =
      await tx`select data from tasks where org_id=current_setting('app.org_id')::uuid and contact_id=${call.contact_id} order by created_at`;
    const meetings: Row[] =
      await tx`select data from meetings where org_id=current_setting('app.org_id')::uuid and contact_id=${call.contact_id} order by created_at`;
    const suppressions: Row[] =
      await tx`select data from suppressions where org_id=current_setting('app.org_id')::uuid and contact_id=${call.contact_id}`;
    const d = call.data;
    const c = contact?.data || {};
    return {
      status: d.status,
      bound: !!d.providerId,
      finalized: !!d.finalized,
      summary: d.summary || null,
      outcome: d.outcome || null,
      endedReason: d.endedReason || null,
      durationSeconds: d.durationSeconds ?? null,
      providerCostUsd: d.providerCostUsd ?? null,
      analysis: d.analysis || null,
      transcript: d.transcript || [],
      contact: {
        id: contact?.id,
        stage: c.stage,
        suppressed: !!c.suppressed,
        emailPermission: !!c.emailPermission,
        smsPermission: !!c.smsPermission,
        voicePermission: !!c.voicePermission,
        service: c.service,
        equipment: c.equipment,
        painPoints: c.painPoints,
        timeline: c.timeline,
        role: c.role,
        budget: c.budget,
      },
      tools: tools.map((t) => ({
        name: String(t.data.name),
        result: t.data.result,
      })),
      tasks: tasks.map((t) => ({
        title: String(t.data.title),
        dueAt: String(t.data.dueAt || ''),
        status: String(t.data.status),
      })),
      meetings: meetings.map((m) => ({
        start: String(m.data.start),
        status: String(m.data.status),
      })),
      suppressed: suppressions.length > 0,
    };
  });
}
