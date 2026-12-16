import './local-db-guard';
import { NextRequest } from 'next/server';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import nock from 'nock';
import { randomUUID } from 'node:crypto';
import {
  publishAssistant,
  placeCall,
  sendEmail,
  sendSms,
  bookCalendar,
  recordingDownloadUrl,
} from '../lib/providers';
import { verifyResend } from '../lib/webhooks';
import { defaultAgent } from '../lib/agent';
import { sql, tenant, insert, list, patch } from '../lib/db';
import { tick } from '../worker/processor';
import { enqueue, action, applyCallEvent } from '../lib/domain';
import { type Entity, type Context, tables } from '../lib/types';
import { retentionPlan, redactExpired } from '../lib/retention';
nock.restore();
const ctx: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' };
const lead = {
  id: randomUUID(),
  org_id: ctx.orgId,
  contact_id: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  data: {
    name: 'Example caller',
    company: 'Fictional',
    phone: '+447700900123',
    email: 'owner@example.org',
  },
} as Entity;
const msg = {
  ...lead,
  id: randomUUID(),
  data: { channel: 'email', subject: 'Requested information', body: 'Approved follow-up text' },
};
before(async () => {
  process.env.APP_MODE = 'test';
  Object.assign(process.env, {
    WORKSPACE_ORG_ID: ctx.orgId,
    NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-anon',
    VAPI_API_KEY: 'fixture-not-a-real-key',
    VAPI_PHONE_NUMBER_ID: 'fixture-number',
    VAPI_SERVER_CREDENTIAL_ID: 'fixture-credential',
    APP_URL: 'https://workspace.example.org',
    TEST_ALLOWLIST: '+447700900123,owner@example.org',
    RESEND_API_KEY: 're_fixture',
    RESEND_WEBHOOK_SECRET: 'whsec_ZmFrZS1zZWNyZXQ=',
    TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
    TWILIO_AUTH_TOKEN: 'fixture-token',
    TWILIO_SMS_FROM: 'Example',
    SMS_OPTOUT_TEXT: 'Opt out via privacy@example.org',
    EMAIL_FROM: 'sales@example.org',
    EMAIL_REPLY_DOMAIN: 'replies.example.org',
    GOOGLE_CLIENT_ID: 'fixture-client',
    GOOGLE_CLIENT_SECRET: 'fixture-secret',
    GOOGLE_REFRESH_TOKEN: 'fixture-refresh',
    GOOGLE_CALENDAR_ID: 'fixture-calendar',
  });
  await sql`insert into organisations(id,name,mode) values(${ctx.orgId},'Provider fixture tenant','test')`;
  await sql`insert into memberships(org_id,user_id,role,email) values(${ctx.orgId},${ctx.userId},'admin','fixture@example.test')`;
  await tenant(ctx, (tx) =>
    insert(tx, 'settings', {
      activated: true,
      stopOutreach: false,
      concurrency: 1,
      budgetUsd: 100,
      estimatedMinuteUsd: 0.2,
      cooldownHours: 48,
    }),
  );
  nock.activate();
  nock.disableNetConnect();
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
  await sql`delete from memberships where org_id=${ctx.orgId}`;
  await sql`delete from organisations where id=${ctx.orgId}`;
  await sql.end();
});
test('Vapi publishes saved assistant with Bearer credential and supported 11labs contract', async () => {
  const mock = nock('https://api.vapi.ai', {
    reqheaders: { authorization: 'Bearer fixture-not-a-real-key' },
  })
    .post(
      '/assistant',
      (body) =>
        body.voice.provider === '11labs' &&
        body.voice.model === 'eleven_flash_v2_5' &&
        body.server.credentialId === 'fixture-credential' &&
        body.model.tools.some((t: any) => t.function.name === 'suppress_contact'),
    )
    .reply(201, { id: 'saved-fixture' });
  const r = await publishAssistant(defaultAgent, 'cold');
  assert.equal(r.id, 'saved-fixture');
  assert.ok(mock.isDone());
});
test('Vapi outbound uses saved assistant and separate phone number without request-supplied server', async () => {
  const mock = nock('https://api.vapi.ai')
    .post(
      '/call',
      (body) =>
        body.assistantId === 'saved-fixture' &&
        body.phoneNumberId === 'fixture-number' &&
        body.customer.number === lead.data.phone &&
        !body.assistant &&
        !body.assistantOverrides.server &&
        body.name === `wt-${lead.id}`,
    )
    .reply(201, { id: 'call-fixture', status: 'queued' });
  const r = await placeCall(lead, 'saved-fixture', lead.id);
  assert.equal('id' in r && r.id, 'call-fixture');
  assert.ok(mock.isDone());
});
test('Resend requests opt-in email using stable idempotency key and per-lead receiving route', async () => {
  const mock = nock('https://api.resend.com', {
    reqheaders: { 'idempotency-key': `message-${msg.id}` },
  })
    .post(
      '/emails',
      (body) =>
        body.text === msg.data.body && body.reply_to === `reply+${lead.id}@replies.example.org`,
    )
    .reply(200, { id: 'email-fixture' });
  const r = await sendEmail(msg, lead);
  assert.equal(r.data?.id, 'email-fixture');
  assert.ok(mock.isDone());
  assert.throws(() => verifyResend('{}', new Headers()), /./);
});
test('Twilio SMS includes independent sender, callback and real alternative opt-out', async () => {
  const mock = nock('https://api.twilio.com')
    .post('/2010-04-01/Accounts/AC00000000000000000000000000000000/Messages.json', (body) => {
      const p = new URLSearchParams(
        typeof body === 'string' ? body : new URLSearchParams(body).toString(),
      );
      return (
        p.get('From') === 'Example' &&
        p.get('StatusCallback') === 'https://workspace.example.org/api/webhooks/twilio' &&
        p.get('Body')?.includes('privacy@example.org') === true
      );
    })
    .reply(201, { sid: 'SMfixture', status: 'queued' });
  const r = await sendSms(msg, lead);
  assert.equal(r.sid, 'SMfixture');
  assert.ok(mock.isDone());
});
function googleTokens(count: number) {
  nock('https://oauth2.googleapis.com')
    .post('/token')
    .times(count)
    .reply(200, { access_token: 'fixture-google-access', expires_in: 3600 });
}
test('calendar conflict never claims confirmation and never inserts an event', async () => {
  googleTokens(2);
  const start = '2027-01-12T02:00:00.000Z';
  const m = {
    ...msg,
    data: { title: 'Engineer discussion', start, end: '2027-01-12T02:30:00.000Z' },
  };
  nock('https://www.googleapis.com')
    .get(`/calendar/v3/calendars/fixture-calendar/events/${m.id.replaceAll('-', '')}`)
    .reply(404, {});
  nock('https://www.googleapis.com')
    .post('/calendar/v3/freeBusy')
    .reply(200, {
      calendars: { 'fixture-calendar': { busy: [{ start, end: '2027-01-20T00:00:00Z' }] } },
    });
  await assert.rejects(() => bookCalendar(m), /Calendar conflict/);
  assert.deepEqual(nock.pendingMocks(), []);
});
test('calendar deterministic event identity recovers existing accepted booking without inserting twice', async () => {
  googleTokens(1);
  const id = msg.id.replaceAll('-', '');
  nock('https://www.googleapis.com')
    .get(`/calendar/v3/calendars/fixture-calendar/events/${id}`)
    .reply(200, { id, status: 'confirmed' });
  const r = await bookCalendar({ ...msg, data: { start: '2027-01-12T02:00:00Z' } });
  assert.equal(r.id, id);
  assert.equal(r.status, 'confirmed');
  assert.deepEqual(nock.pendingMocks(), []);
});
test('ambiguous Vapi create preserves identity and spend across worker restart without a second call', async () => {
  let callContact = '';
  await tenant(ctx, async (tx) => {
    const a = await insert(tx, 'agent_versions', { ...defaultAgent, version: 1, published: true });
    const s = (await list(tx, 'settings'))[0];
    await patch(tx, 'settings', s.id, { assistants: { [a.id]: { enquiry: 'saved-fixture' } } });
    const c = await insert(tx, 'campaigns', {
      name: 'Fixture',
      type: 'enquiry',
      status: 'Running',
      budgetUsd: 40,
      agentVersionId: a.id,
      concurrency: 1,
      retryLimit: 1,
      startHour: 0,
      endHour: 24,
      weekdays: [1, 2, 3, 4, 5, 6, 7],
    });
    const l = await insert(tx, 'contacts', {
      ...lead.data,
      voicePermission: true,
      basis: 'Fixture explicit request',
      demo: false,
      stage: 'New',
    });
    callContact = l.id;
    await enqueue(
      tx,
      'call',
      l.id,
      { campaignId: c.id, agentVersionId: a.id },
      'ambiguous-fixture',
    );
  });
  const mock = nock('https://api.vapi.ai')
    .post('/call')
    .reply(500, { message: 'Fixture gateway failed after possible provider acceptance' });
  await tick();
  assert.ok(mock.isDone());
  await tenant(ctx, async (tx) => {
    const calls = await list(tx, 'calls', callContact);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].data.status, 'ambiguous');
    assert.ok(
      (await list(tx, 'usage')).some(
        (x) => x.data.callId === calls[0].id && x.data.reservedUsd > 0,
      ),
    );
    const [job] =
      await tx`select * from jobs where org_id=${ctx.orgId} and idempotency_key='ambiguous-fixture'`;
    assert.equal(job.state, 'ambiguous');
    await assert.rejects(
      () => action(ctx, tx, { action: 'retryJob', id: job.id }),
      /Ambiguous jobs require/,
    );
  });
  await tick();
  assert.deepEqual(nock.pendingMocks(), []);
});
test('approved template automation is outcome-bound, permission-gated and idempotent', async () => {
  await tenant(ctx, async (tx) => {
    await insert(tx, 'templates', {
      name: 'Approved test',
      channel: 'email',
      body: 'Fixed approved content',
      approved: true,
      automationEnabled: true,
      outcomes: ['qualified'],
    });
    const l = await insert(tx, 'contacts', {
      name: 'Template fixture',
      company: 'Example',
      email: 'owner@example.org',
      emailPermission: true,
    });
    const call = await insert(tx, 'calls', { status: 'queued', simulated: false }, l.id);
    const event = {
      type: 'end-of-call-report',
      analysis: {
        structuredData: {
          outcome: 'qualified',
          interest: null,
          serviceCategory: null,
          existingSystem: null,
          painPoints: null,
          timeline: null,
          role: null,
          requestedNextAction: null,
          preferredChannel: 'email',
          humanContact: true,
          evidence: [],
        },
      },
    };
    await applyCallEvent(tx, call, event, 'template-fixture-1');
    await applyCallEvent(tx, call, event, 'template-fixture-2');
    const messages = await list(tx, 'messages', l.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.status, 'scheduled');
    assert.equal(messages[0].data.body, 'Fixed approved content');
    await tx`update jobs set state='cancelled' where org_id=${ctx.orgId} and contact_id=${l.id}`;
  });
});
test('retention redacts expired demo histories and derived audit content, not provider copies it cannot delete', async () => {
  await tenant(ctx, async (tx) => {
    const call = await insert(tx, 'calls', {
      simulated: true,
      transcript: [{ role: 'user', text: 'Private old transcript' }],
    });
    await tx`update calls set created_at=now()-interval '120 days' where id=${call.id}`;
    await patch(tx, 'calls', call.id, { summary: 'Old summary' });
  });
  const plan = await retentionPlan(ctx);
  assert.ok(plan.length >= 1);
  const r = await redactExpired(ctx);
  assert.ok(
    r.some((x) => x.status === 'redacted'),
    JSON.stringify(r),
  );
  await tenant(ctx, async (tx) => {
    assert.ok(
      !(await list(tx, 'audit_entries')).some((x) =>
        JSON.stringify(x.data).includes('Private old transcript'),
      ),
    );
  });
});

test('recording artifact uses authenticated endpoint and refreshes expiring signed URLs', async () => {
  const mock = nock('https://api.vapi.ai', {
    reqheaders: { authorization: 'Bearer fixture-not-a-real-key' },
  })
    .get('/call/artifact-fixture/mono-recording')
    .reply(302, '', { Location: 'https://storage.example.org/audio?signature=one' })
    .get('/call/artifact-fixture/mono-recording')
    .reply(302, '', { Location: 'https://storage.example.org/audio?signature=two' });
  assert.match(await recordingDownloadUrl('artifact-fixture'), /signature=one/);
  assert.match(await recordingDownloadUrl('artifact-fixture'), /signature=two/);
  assert.ok(mock.isDone());
});

test('definitive email rejection is failed, and an explicit safe retry sends once', async () => {
  let id = '',
    jobId = '';
  await tenant(ctx, async (tx) => {
    const l = await insert(tx, 'contacts', {
      name: 'Email fixture',
      company: 'Example',
      email: 'owner@example.org',
      emailPermission: true,
      demo: false,
    });
    const m = await insert(
      tx,
      'messages',
      {
        channel: 'email',
        direction: 'outbound',
        status: 'scheduled',
        subject: 'Requested information',
        body: 'Approved text',
      },
      l.id,
    );
    id = m.id;
    jobId = (await enqueue(tx, 'send', l.id, { messageId: m.id }, 'rejected-email-fixture')).id;
  });
  const reject = nock('https://api.resend.com')
    .post('/emails')
    .reply(400, { statusCode: 400, name: 'validation_error', message: 'Fixture rejected request' });
  await tick();
  assert.ok(reject.isDone());
  await tenant(ctx, async (tx) => {
    const [j] = await tx`select * from jobs where id=${jobId} and org_id=${ctx.orgId}`;
    assert.equal(j.state, 'failed');
    assert.equal((await list(tx, 'messages')).find((x) => x.id === id)?.data.status, 'failed');
    await action(ctx, tx, { action: 'retryJob', id: jobId });
  });
  const accept = nock('https://api.resend.com')
    .post('/emails')
    .reply(200, { id: 'retry-email-provider-id' });
  await tick();
  assert.ok(accept.isDone());
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'messages')).find((x) => x.id === id)?.data.status, 'sent');
    assert.equal((await list(tx, 'usage')).filter((x) => x.data.messageId === id).length, 1);
  });
});

test('authenticated operator reconciles an existing calendar booking through the API without another write', async () => {
  let meetingId = '',
    jobId = '';
  await tenant(ctx, async (tx) => {
    const l = await insert(tx, 'contacts', { name: 'Reconciliation fixture', company: 'Example' });
    const m = await insert(
      tx,
      'meetings',
      {
        status: 'Reconciliation required',
        start: '2027-01-12T02:00:00Z',
        end: '2027-01-12T02:30:00Z',
      },
      l.id,
    );
    meetingId = m.id;
    const j = await enqueue(tx, 'book', l.id, { meetingId: m.id }, 'reconcile-api-fixture');
    jobId = j.id;
    await tx`update jobs set state='ambiguous' where id=${j.id} and org_id=${ctx.orgId}`;
  });
  nock('https://fixture.supabase.co').get('/auth/v1/user').reply(200, {
    id: ctx.userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'fixture@example.test',
  });
  googleTokens(1);
  const eventId = meetingId.replaceAll('-', '');
  nock('https://www.googleapis.com')
    .get(`/calendar/v3/calendars/fixture-calendar/events/${eventId}`)
    .reply(200, { id: eventId, status: 'confirmed' });
  const { POST } = await import('../app/api/workspace/route');
  const response = await POST(
    new NextRequest('https://workspace.example.org/api/workspace', {
      method: 'POST',
      headers: {
        Origin: 'https://workspace.example.org',
        Cookie: 'wt-access=fixture-access-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'reconcileJob', id: jobId }),
    }),
  );
  assert.equal(response.status, 200, await response.text());
  await tenant(ctx, async (tx) => {
    assert.equal(
      (await list(tx, 'meetings')).find((m) => m.id === meetingId)?.data.status,
      'Confirmed',
    );
    const [j] = await tx`select state from jobs where id=${jobId} and org_id=${ctx.orgId}`;
    assert.equal(j.state, 'succeeded');
  });
  assert.deepEqual(nock.pendingMocks(), []);
});
