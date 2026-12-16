import './local-db-guard';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import nock from 'nock';
import { randomUUID, createHmac } from 'node:crypto';
import { sql, tenant, insert, get } from '../lib/db';
import { type Context, tables } from '../lib/types';
import { createVoiceTestSession, signPublicToken, voiceTestResult } from '../lib/voice-test';
import { webhook } from '../lib/webhooks';
import { eligibility } from '../lib/domain';
import { assistantPayload, defaultAgent } from '../lib/agent';

nock.restore();
const ctx: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' };
const agentVersionId = randomUUID();
const assistantId = 'asst-fixture-cold';
const vapiOrgId = randomUUID();
const KEY = 'fixture-private-key-not-real';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
const persona = { agentVersionId, type: 'cold', company: 'Example Plant', name: 'Facilities' };

function remoteCall(id: string, sessionId: unknown, overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id,
    orgId: vapiOrgId,
    createdAt: now,
    updatedAt: now,
    type: 'webCall',
    status: 'in-progress',
    assistantId,
    assistantOverrides: { variableValues: { webTestSessionId: sessionId } },
    ...overrides,
  };
}
async function newSession() {
  nock('https://api.vapi.ai')
    .get(`/assistant/${assistantId}`)
    .reply(200, { id: assistantId, orgId: vapiOrgId, createdAt: '', updatedAt: '' });
  return createVoiceTestSession(ctx, persona);
}
const toolEvent = (callId: string, toolId: string, name: string, args: object) => ({
  message: {
    type: 'tool-calls',
    call: { id: callId, type: 'webCall' },
    toolCallList: [{ id: toolId, function: { name, arguments: args } }],
  },
});

before(async () => {
  process.env.APP_MODE = 'test';
  Object.assign(process.env, {
    WORKSPACE_ORG_ID: ctx.orgId,
    VAPI_API_KEY: KEY,
    VAPI_WEBHOOK_SECRET: 'test-secret-with-at-least-32-characters',
    VAPI_SERVER_CREDENTIAL_ID: 'fixture-credential',
    APP_URL: 'https://workspace.example.org',
  });
  delete process.env.VAPI_PHONE_NUMBER_ID;
  await sql`insert into organisations(id,name,mode) values(${ctx.orgId},'Voice test tenant','test')`;
  await tenant(ctx, async (tx) => {
    await insert(
      tx,
      'agent_versions',
      { ...defaultAgent, version: 1, published: true },
      undefined,
      agentVersionId,
    );
    await insert(tx, 'settings', {
      stopOutreach: false,
      activated: false,
      concurrency: 1,
      budgetUsd: 50,
      assistants: { [agentVersionId]: { cold: assistantId } },
    });
  });
  nock.activate();
  nock.disableNetConnect();
});
beforeEach(async () => {
  // One active browser test per organisation; close earlier fixtures.
  await sql`update calls set data=data||'{"finalized":true}' where org_id=${ctx.orgId}`;
  nock.cleanAll();
});
after(async () => {
  nock.cleanAll();
  nock.restore();
  nock.enableNetConnect();
  process.env.APP_MODE = 'demo';
  await sql`delete from jobs where org_id=${ctx.orgId}`;
  for (const t of tables.filter((x) => x !== 'contacts'))
    await sql`delete from ${sql(t)} where org_id=${ctx.orgId}`;
  await sql`delete from contacts where org_id=${ctx.orgId}`;
  await sql`delete from webhook_receipts where org_id=${ctx.orgId}`;
  await sql`delete from organisations where id=${ctx.orgId}`;
  await sql.end();
});

test('public JWT follows the documented HS256 contract and restrictions', () => {
  const now = Date.UTC(2026, 11, 16, 2, 0, 0);
  const token = signPublicToken(
    KEY,
    { orgId: vapiOrgId, origin: 'https://workspace.example.org', assistantId },
    now,
  );
  const [h, p, s] = token.split('.');
  assert.deepEqual(decode(h), { alg: 'HS256', typ: 'JWT' });
  assert.equal(createHmac('sha256', KEY).update(`${h}.${p}`).digest('base64url'), s);
  const claims = decode(p);
  assert.equal(claims.orgId, vapiOrgId);
  assert.equal(claims.exp, now / 1000 + 900);
  assert.equal(claims.token.tag, 'public');
  assert.deepEqual(claims.token.restrictions.allowedOrigins, ['https://workspace.example.org']);
  assert.deepEqual(claims.token.restrictions.allowedAssistantIds, [assistantId]);
  assert.equal(claims.token.restrictions.allowTransientAssistant, false);
  const capped = decode(
    signPublicToken(KEY, { orgId: 'o', origin: 'x', assistantId, ttlSeconds: 99999 }, now).split(
      '.',
    )[1],
  );
  assert.equal(capped.exp, now / 1000 + 3600);
});

test('session needs no phone number, creates a never-contactable persona, one at a time', async () => {
  const s = await newSession();
  assert.equal(decode(s.token.split('.')[1]).orgId, vapiOrgId);
  assert.equal(s.variableValues.webTestSessionId, s.sessionId);
  await tenant(ctx, async (tx) => {
    const contact = await get(tx, 'contacts', s.contactId);
    assert.equal(contact.data.voiceTest, true);
    assert.equal(contact.data.phone, '');
    assert.equal(contact.data.voicePermission, false);
    const call = await get(tx, 'calls', s.sessionId);
    assert.equal(call.data.webTest, true);
    assert.equal(call.data.assistantId, assistantId);
    const reasons = await eligibility(tx, contact, {
      id: 'x',
      data: { status: 'Running' },
    } as never);
    assert.ok(reasons.some((r: string) => /voice-test persona/.test(r)));
  });
  await assert.rejects(() => newSession(), /Another browser test/);
});

test('session is admin-only, test-mode-only and requires a published assistant', async () => {
  await assert.rejects(
    () => createVoiceTestSession({ ...ctx, role: 'sales' }, persona),
    /admin required/,
  );
  await assert.rejects(
    () => createVoiceTestSession(ctx, { ...persona, type: 'enquiry' }),
    /Publish this agent version/,
  );
  await assert.rejects(
    () => createVoiceTestSession(ctx, { ...persona, tenantId: randomUUID() }),
    /Unrecognized key/,
  );
  process.env.APP_MODE = 'demo';
  try {
    await assert.rejects(() => createVoiceTestSession(ctx, persona), /APP_MODE=test/);
  } finally {
    process.env.APP_MODE = 'test';
  }
});

test('web-call webhook binds via the provider copy, runs tools and persists the report', async () => {
  const s = await newSession();
  const callId = 'web-call-' + randomUUID();
  const remote = nock('https://api.vapi.ai')
    .get(`/call/${callId}`)
    .reply(200, remoteCall(callId, s.sessionId));
  const r = await webhook(
    'vapi',
    toolEvent(callId, 'tc-' + randomUUID(), 'update_lead', { timeline: 'Next quarter' }),
  );
  assert.equal(r.results[0].result, JSON.stringify({ status: 'recorded' }));
  assert.ok(remote.isDone());
  // Bound now: later events need no provider lookup (nock would fail any request).
  await webhook(
    'vapi',
    toolEvent(callId, 'tc-' + randomUUID(), 'suppress_contact', {
      reason: 'Asked not to be called',
    }),
  );
  await webhook('vapi', {
    message: {
      type: 'end-of-call-report',
      call: { id: callId, type: 'webCall' },
      endedReason: 'customer-ended-call',
      cost: 0.12,
      artifact: {
        messages: [
          { role: 'bot', message: 'Hello' },
          { role: 'user', message: 'Stop calling' },
        ],
      },
      analysis: { summary: 'Caller opted out.' },
    },
  });
  const result = await voiceTestResult(ctx, s.sessionId);
  assert.equal(result.bound, true);
  assert.equal(result.finalized, true);
  assert.equal(result.contact.timeline, 'Next quarter');
  assert.equal(result.suppressed, true);
  assert.equal(result.providerCostUsd, 0.12);
  assert.deepEqual(
    result.tools.map((t) => t.name),
    ['update_lead', 'suppress_contact'],
  );
  assert.equal(result.transcript.length, 2);
});

test('web-call binding refuses anything the provider copy does not prove', async () => {
  const s = await newSession();
  const cases: [string, Record<string, unknown>][] = [
    ['wrong assistant', remoteCall('x', s.sessionId, { assistantId: 'asst-other' })],
    ['unknown session', remoteCall('x', randomUUID())],
    ['not a web call', remoteCall('x', s.sessionId, { type: 'outboundPhoneCall' })],
    [
      'started after expiry',
      remoteCall('x', s.sessionId, { createdAt: new Date(Date.now() + 3600000).toISOString() }),
    ],
    ['no session variable', remoteCall('x', undefined, { assistantOverrides: {} })],
  ];
  for (const [label, body] of cases) {
    const callId = 'web-call-' + randomUUID();
    nock('https://api.vapi.ai')
      .get(`/call/${callId}`)
      .reply(200, { ...body, id: callId });
    await assert.rejects(
      () => webhook('vapi', toolEvent(callId, 'tc-' + randomUUID(), 'update_lead', { role: 'x' })),
      /lacks workspace number identity/,
      label,
    );
  }
  // A webhook body naming the session is not trusted when Vapi's copy does not match.
  const callId = 'web-call-' + randomUUID();
  nock('https://api.vapi.ai').get(`/call/${callId}`).reply(200, remoteCall(callId, randomUUID()));
  const spoof = toolEvent(callId, 'tc-' + randomUUID(), 'update_lead', { role: 'x' });
  (spoof.message.call as Record<string, unknown>).assistantOverrides = {
    variableValues: { webTestSessionId: s.sessionId },
  };
  await assert.rejects(() => webhook('vapi', spoof), /lacks workspace number identity/);
  // A session already bound to one provider call cannot be claimed by another.
  const first = 'web-call-' + randomUUID();
  nock('https://api.vapi.ai').get(`/call/${first}`).reply(200, remoteCall(first, s.sessionId));
  await webhook('vapi', toolEvent(first, 'tc-' + randomUUID(), 'update_lead', { role: 'Manager' }));
  const second = 'web-call-' + randomUUID();
  nock('https://api.vapi.ai').get(`/call/${second}`).reply(200, remoteCall(second, s.sessionId));
  await assert.rejects(
    () => webhook('vapi', toolEvent(second, 'tc-' + randomUUID(), 'update_lead', { role: 'x' })),
    /lacks workspace number identity/,
  );
  assert.equal((await voiceTestResult(ctx, s.sessionId)).contact.role, 'Manager');
});

test('saved assistant no longer subscribes to per-utterance transcript webhooks', () => {
  const payload = assistantPayload(defaultAgent, 'cold', { url: 'https://x', credentialId: 'c' });
  assert.deepEqual(payload.serverMessages, ['status-update', 'end-of-call-report', 'tool-calls']);
});
