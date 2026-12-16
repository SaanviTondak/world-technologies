import './local-db-guard';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sql, tenant, insert, get, list, writeAccess } from '../lib/db';
import { type Context, tables } from '../lib/types';
import {
  action,
  eligibility,
  suppress,
  enqueue,
  applyCallEvent,
  incomingReply,
} from '../lib/domain';
import { normalizePhone, csvPreview, csvExport } from '../lib/validation';
import { inWindow, nextWindow } from '../lib/scheduling';
import { executeTool } from '../lib/tools';
import { verifyVapi, verifyTwilio, webhook } from '../lib/webhooks';
import { defaultAgent, assistantPayload } from '../lib/agent';
import { tick } from '../worker/processor';
import { safeFetch } from '../lib/ingestion';
import { assertDestination } from '../lib/config';
const a: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' },
  b: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' };
let leadId: string, campaignId: string, agentId: string;
before(async () => {
  for (const c of [a, b]) {
    await sql`insert into organisations(id,name,mode) values(${c.orgId},'Test tenant','demo')`;
    await tenant(c, async (tx) => {
      await insert(tx, 'settings', {
        stopOutreach: false,
        activated: false,
        concurrency: 1,
        budgetUsd: 100,
        estimatedMinuteUsd: 0.2,
        cooldownHours: 48,
        retentionDays: 90,
      });
    });
  }
  await tenant(a, async (tx) => {
    agentId = (await insert(tx, 'agent_versions', { ...defaultAgent, version: 1, published: true }))
      .id;
    leadId = (
      await insert(tx, 'contacts', {
        company: 'Example test factory',
        name: 'Taylor Test',
        email: 'taylor@example.test',
        phone: '+12025550199',
        voicePermission: true,
        emailPermission: true,
        smsPermission: false,
        basis: 'Fictional explicit request',
        stage: 'New',
        demo: true,
      })
    ).id;
    campaignId = (
      await insert(tx, 'campaigns', {
        name: 'Test enquiry',
        type: 'enquiry',
        status: 'Running',
        agentVersionId: agentId,
        budgetUsd: 40,
        concurrency: 1,
        retryLimit: 1,
      })
    ).id;
  });
});
after(async () => {
  for (const c of [a, b]) {
    await sql`delete from webhook_receipts where org_id=${c.orgId}`;
    await sql`delete from jobs where org_id=${c.orgId}`;
    for (const table of [...tables].filter((x) => x !== 'contacts'))
      await sql`delete from ${sql(table)} where org_id=${c.orgId}`;
    await sql`delete from contacts where org_id=${c.orgId}`;
    await sql`delete from organisations where id=${c.orgId}`;
  }
  await sql.end();
});
test('normalises Singapore phone; rejects invalid input', () => {
  assert.equal(normalizePhone('8268 2912'), '+6582682912');
  assert.throws(() => normalizePhone('123'));
});
test('CSV validates rows, mappings and never grants channel permission', () => {
  const r = csvPreview(
    'Business,Person,phone,email,voicePermission\nExample,Robin,+12025550180,robin@example.test,true',
    { Business: 'company', Person: 'name' },
  );
  assert.equal(r[0].data?.company, 'Example');
  assert.equal(r[0].data?.voicePermission, false);
  assert.equal(csvPreview('company,name,phone\nTest,Robin,nope')[0].errors.length, 1);
});
test('CSV export neutralises spreadsheet formulas, whitespace and quotes', () => {
  const csv = csvExport([{ name: ' =HYPERLINK("bad")', phone: '+6582682912' }], ['name', 'phone']);
  assert.match(csv, /"' =HYPERLINK/);
  assert.match(csv, /"'\+6582682912"/);
  assert.match(csv, /""bad""/);
});
test('Singapore windows handle weekend, exclusion date and closing boundary', () => {
  assert.equal(inWindow(new Date('2026-12-14T01:00:00Z')), true);
  assert.equal(inWindow(new Date('2026-12-14T10:00:00Z')), false);
  assert.equal(
    nextWindow(new Date('2026-12-18T10:00:00Z')).toISOString(),
    '2026-12-21T01:00:00.000Z',
  );
  assert.equal(
    nextWindow(new Date('2026-12-18T10:00:00Z'), { exclusionDates: ['2026-12-21'] }).toISOString(),
    '2026-12-22T01:00:00.000Z',
  );
});
test('RLS isolates organisations, exports and direct lookups', async () => {
  await tenant(b, async (tx) => {
    assert.equal((await list(tx, 'contacts')).length, 0);
    await assert.rejects(() => get(tx, 'contacts', leadId), /access denied/);
    const rows = await tx`select * from contacts where id=${leadId}`;
    assert.equal(rows.length, 0);
  });
});
test('viewer cannot mutate through domain or directly through RLS', async () => {
  assert.throws(() => writeAccess({ ...a, role: 'viewer' }), /Permission denied/);
  await assert.rejects(
    () => tenant({ ...a, role: 'viewer' }, (tx) => insert(tx, 'contacts', { name: 'Forbidden' })),
    /row-level security/,
  );
  await tenant({ ...a, role: 'viewer' }, async (tx) => {
    assert.equal(
      (await tx`update contacts set data='{}' where id=${leadId} returning id`).length,
      0,
    );
  });
});
test('sales cannot change admin configuration via RLS', async () => {
  await assert.rejects(
    () => tenant({ ...a, role: 'sales' }, (tx) => insert(tx, 'settings', {})),
    /row-level security/,
  );
  await assert.rejects(
    () =>
      tenant({ ...a, role: 'sales' }, (tx) =>
        action({ ...a, role: 'sales' }, tx, { action: 'saveAgent', data: defaultAgent }),
      ),
    /admin required/,
  );
});
test('shared company switchboard does not merge different people', async () => {
  await tenant(a, async (tx) => {
    const row = await action(a, tx, {
      action: 'createLead',
      data: {
        company: 'Example test factory',
        name: 'Another Person',
        email: 'another@example.test',
        phone: '+12025550199',
      },
    });
    assert.notEqual(row.id, leadId);
    await assert.rejects(
      () =>
        action(a, tx, {
          action: 'createLead',
          data: {
            company: 'Example test factory',
            name: 'Another Person',
            email: 'another@example.test',
            phone: '+12025550199',
          },
        }),
      /duplicate/,
    );
  });
});
test('authenticated Vapi and Twilio reject bad or missing credentials', () => {
  process.env.VAPI_WEBHOOK_SECRET = 'test-secret-with-at-least-32-characters';
  assert.throws(() => verifyVapi(null), /authentication/);
  assert.throws(() => verifyVapi('Bearer wrong'), /authentication/);
  verifyVapi('Bearer ' + process.env.VAPI_WEBHOOK_SECRET);
  process.env.TWILIO_AUTH_TOKEN = 'fake-test-token';
  assert.throws(() => verifyTwilio('wrong', 'https://example.test/webhook', {}), /authentication/);
});
test('supported voice payload uses Vapi + 11labs + Nova-3 keyterm, server credential and bounded call', () => {
  const p = assistantPayload(defaultAgent, 'enquiry', {
    url: 'https://example.test/api/webhooks/vapi',
    credentialId: 'test-id',
  });
  assert.equal(p.voice.provider, '11labs');
  assert.equal(p.voice.model, 'eleven_flash_v2_5');
  assert.equal(p.transcriber.model, 'nova-3');
  assert.ok(p.transcriber.keyterm.length);
  assert.equal(p.server.credentialId, 'test-id');
  assert.equal(p.artifactPlan.recordingEnabled, false);
  assert.ok(p.model.messages[0].content.includes('existing enquiry'));
});
test('duplicate and out-of-order events cannot reopen calls or duplicate drafts', async () => {
  await tenant(a, async (tx) => {
    const call = await insert(
      tx,
      'calls',
      { status: 'queued', campaignId, simulated: true },
      leadId,
    );
    const end = {
      type: 'end-of-call-report',
      startedAt: '2026-12-14T01:00:00Z',
      endedAt: '2026-12-14T01:02:00Z',
      analysis: {
        structuredData: {
          outcome: 'qualified',
          interest: null,
          serviceCategory: null,
          existingSystem: null,
          painPoints: null,
          timeline: null,
          role: null,
          requestedNextAction: 'Engineer callback',
          preferredChannel: 'email',
          humanContact: true,
          evidence: [],
        },
      },
    };
    await applyCallEvent(tx, call, end, 'event-a');
    const count = (await list(tx, 'messages', leadId)).length;
    await applyCallEvent(tx, call, end, 'event-a');
    await applyCallEvent(tx, call, { type: 'status-update', status: 'ringing' }, 'event-b');
    assert.equal((await get(tx, 'calls', call.id)).data.status, 'ended');
    assert.equal((await list(tx, 'messages', leadId)).length, count);
  });
});
test('late analysis applies once after call completion', async () => {
  await tenant(a, async (tx) => {
    const call = await insert(tx, 'calls', { status: 'queued', simulated: true }, leadId);
    await applyCallEvent(tx, call, { type: 'end-of-call-report' }, 'late-empty');
    const count = (await list(tx, 'tasks', leadId)).length;
    const event = {
      type: 'end-of-call-report',
      analysis: {
        structuredData: {
          outcome: 'callback',
          interest: null,
          serviceCategory: null,
          existingSystem: null,
          painPoints: null,
          timeline: null,
          role: null,
          requestedNextAction: 'Late callback',
          preferredChannel: null,
          humanContact: true,
          evidence: [],
        },
      },
    };
    await applyCallEvent(tx, call, event, 'late-analysis');
    await applyCallEvent(tx, call, event, 'late-analysis-different-delivery');
    assert.equal((await list(tx, 'tasks', leadId)).length, count + 1);
  });
});
test('tools are scoped, strict and idempotent; suppression immediately cancels work', async () => {
  await tenant(a, async (tx) => {
    const l = await insert(
      tx,
      'contacts',
      { company: 'Tool test', name: 'Caller', phone: '+12025550170', email: 'tool@example.test' },
      undefined,
    );
    const call = await insert(tx, 'calls', { status: 'in-progress' }, l.id);
    await assert.rejects(() =>
      executeTool(tx, call, {
        id: 'bad',
        function: { name: 'update_lead', arguments: { contactId: leadId, service: 'Bad' } },
      }),
    );
    await enqueue(tx, 'send', l.id, {}, 'suppression-test');
    const tool = {
      id: 'suppress-test',
      function: { name: 'suppress_contact', arguments: { reason: 'Caller asked to stop' } },
    };
    await executeTool(tx, call, tool);
    await executeTool(tx, call, tool);
    assert.equal((await list(tx, 'suppressions', l.id)).length, 1);
    assert.equal(
      (
        await tx`select state from jobs where idempotency_key='suppression-test' and org_id=${a.orgId}`
      )[0].state,
      'cancelled',
    );
    assert.equal((await get(tx, 'contacts', l.id)).data.suppressed, true);
  });
});
test('replies cancel queued sequences and create staff task; opt-out persists', async () => {
  await tenant(a, async (tx) => {
    const l = await insert(tx, 'contacts', {
      name: 'Reply caller',
      company: 'Example',
      email: 'reply@example.test',
      phone: '+12025550171',
      emailPermission: true,
    });
    await enqueue(tx, 'send', l.id, {}, 'reply-test');
    await incomingReply(tx, l, 'email', 'Please stop and remove me', 'reply-test-id');
    assert.equal((await get(tx, 'contacts', l.id)).data.suppressed, true);
    assert.equal(
      (await tx`select state from jobs where idempotency_key='reply-test' and org_id=${a.orgId}`)[0]
        .state,
      'cancelled',
    );
    assert.ok((await list(tx, 'tasks', l.id)).length > 0);
  });
});
test('one-way sender refuses simulated reply and meetings remain pending without credentials', async () => {
  await tenant(a, async (tx) => {
    const m = await insert(tx, 'messages', { channel: 'sms', status: 'draft' }, leadId);
    await assert.rejects(
      () => action(a, tx, { action: 'demoReply', id: m.id, body: 'STOP' }),
      /one-way/,
    );
    const meeting = await action(a, tx, {
      action: 'meetingRequest',
      contactId: leadId,
      start: new Date(Date.now() + 86400000).toISOString(),
    });
    assert.equal(meeting.data.status, 'Pending request');
    await assert.rejects(
      () => action(a, tx, { action: 'bookMeeting', id: meeting.id }),
      /setup required/,
    );
    assert.equal((await get(tx, 'meetings', meeting.id)).data.status, 'Pending request');
  });
});
test('worker rechecks suppression and pause; lease expiration never repeats paid actions', async () => {
  const l = await tenant(a, async (tx) => {
    const l = await insert(tx, 'contacts', {
      name: 'Worker test',
      company: 'Example',
      phone: '+12025550172',
      voicePermission: true,
      basis: 'test',
      demo: true,
    });
    await enqueue(tx, 'call', l.id, { campaignId, agentVersionId: agentId }, 'worker-suppress');
    await suppress(tx, l, 'Stop immediately');
    return l;
  });
  assert.ok(l.id);
  await tick();
  await tenant(a, async (tx) => {
    assert.equal((await list(tx, 'calls', l.id)).length, 0);
    await enqueue(tx, 'call', leadId, { campaignId, agentVersionId: agentId }, 'expired');
    await tx`update jobs set state='leased',lease_until=now()-interval '1 minute' where org_id=${a.orgId} and idempotency_key='expired'`;
  });
  await tick();
  assert.equal(
    (await sql`select state from jobs where org_id=${a.orgId} and idempotency_key='expired'`)[0]
      .state,
    'ambiguous',
  );
});
test('eligibility accounts for cooldowns, permissions, paused execution', async () => {
  await tenant(a, async (tx) => {
    const l = await get(tx, 'contacts', leadId);
    const c = await get(tx, 'campaigns', campaignId);
    assert.ok((await eligibility(tx, l, c)).includes('Contact cooldown active'));
    const paused = { ...c, data: { ...c.data, status: 'Paused' } };
    assert.ok(
      (await eligibility(tx, l, paused, new Date(), true)).includes('Campaign is not running'),
    );
    const newLead = await insert(tx, 'contacts', {
      name: 'No permission',
      company: 'Example',
      phone: '+12025550173',
    });
    assert.ok(
      (await eligibility(tx, newLead, c)).includes('Voice contact basis requires staff review'),
    );
  });
});
test('SSRF rejects protocols, credentials and local/private addresses', async () => {
  for (const url of [
    'file:///etc/passwd',
    'http://example.com',
    'https://user:pass@example.com',
    'https://127.0.0.1',
    'https://[::1]',
    'https://10.0.0.1',
  ])
    await assert.rejects(() => safeFetch(url));
});
test('demo cannot route external actions; test mode allowlist is explicit', () => {
  assert.throws(() => assertDestination('+6582682912'), /Demo/);
  process.env.APP_MODE = 'test';
  process.env.TEST_ALLOWLIST = '+6582682912';
  assertDestination('+6582682912');
  assert.throws(() => assertDestination('+6599999999'), /ALLOWLIST/);
  assert.throws(() => assertDestination('someone@example.test'), /Fictional/);
  process.env.APP_MODE = 'demo';
});
test('webhook receipt is atomic with effects and tenant is server-bound', async () => {
  process.env.APP_MODE = 'test';
  process.env.WORKSPACE_ORG_ID = b.orgId;
  process.env.VAPI_PHONE_NUMBER_ID = 'test-number';
  await sql`update organisations set mode='test' where id=${b.orgId}`;
  try {
    let callId = '';
    await tenant(b, async (tx) => {
      const l = await insert(tx, 'contacts', { name: 'Webhook contact', company: 'Fictional' });
      const c = await insert(
        tx,
        'calls',
        { providerId: 'webhook-provider-test', status: 'queued' },
        l.id,
      );
      callId = c.id;
    });
    const p = {
      message: {
        type: 'status-update',
        status: 'ringing',
        call: { id: 'webhook-provider-test', phoneNumberId: 'test-number' },
      },
    };
    await webhook('vapi', p, 'fixture-1');
    await webhook('vapi', p, 'fixture-1');
    await tenant(b, async (tx) => {
      assert.equal((await get(tx, 'calls', callId)).data.status, 'ringing');
      assert.equal((await list(tx, 'call_events')).length, 1);
    });
    await assert.rejects(() =>
      webhook(
        'vapi',
        {
          message: { type: 'status-update', call: { id: 'unknown', phoneNumberId: 'test-number' } },
        },
        'bad-event',
      ),
    );
    assert.equal(
      (await sql`select * from webhook_receipts where provider='vapi' and event_key='bad-event'`)
        .length,
      0,
    );
  } finally {
    process.env.APP_MODE = 'demo';
    await sql`update organisations set mode='demo' where id=${b.orgId}`;
  }
});

test('paused campaign jobs defer without preparing or placing a call', async () => {
  let id = '';
  let contact = '';
  await tenant(a, async (tx) => {
    const c = await insert(tx, 'campaigns', {
      name: 'Paused worker fixture',
      status: 'Paused',
      type: 'enquiry',
      agentVersionId: agentId,
      budgetUsd: 10,
      concurrency: 1,
      retryLimit: 1,
    });
    const l = await insert(tx, 'contacts', {
      name: 'Paused caller',
      company: 'Example',
      phone: '+12025550174',
      voicePermission: true,
      basis: 'Fixture',
      demo: true,
    });
    contact = l.id;
    id = (
      await enqueue(
        tx,
        'call',
        l.id,
        { campaignId: c.id, agentVersionId: agentId },
        'paused-worker-fixture',
      )
    ).id;
  });
  await tick();
  await tenant(a, async (tx) => {
    assert.equal((await list(tx, 'calls', contact)).length, 0);
    const [job] = await tx`select * from jobs where id=${id} and org_id=${a.orgId}`;
    assert.equal(job.state, 'queued');
    assert.match(job.error, /paused/);
    await tx`update jobs set state='cancelled' where id=${id} and org_id=${a.orgId}`;
  });
});

test('worker enforces concurrency and approximate spend in database logic', async () => {
  let active = '';
  let contact = '';
  let jobId = '';
  await tenant(a, async (tx) => {
    await tx`update calls set data=data||'{"status":"ended"}'::jsonb where org_id=${a.orgId}`;
    const l = await insert(tx, 'contacts', {
      name: 'Concurrency caller',
      company: 'Example',
      phone: '+12025550175',
      voicePermission: true,
      basis: 'Fixture',
      demo: true,
    });
    contact = l.id;
    active = (await insert(tx, 'calls', { status: 'in-progress', simulated: true, campaignId })).id;
    jobId = (
      await enqueue(tx, 'call', l.id, { campaignId, agentVersionId: agentId }, 'capacity-fixture')
    ).id;
  });
  await tick();
  await tenant(a, async (tx) => {
    assert.equal((await list(tx, 'calls', contact)).length, 0);
    const [j] = await tx`select * from jobs where id=${jobId} and org_id=${a.orgId}`;
    assert.equal(j.state, 'queued');
    assert.match(j.error, /concurrency/);
    await tx`update calls set data=data||'{"status":"ended"}'::jsonb where id=${active} and org_id=${a.orgId}`;
    await tx`update jobs set run_at=now() where id=${jobId} and org_id=${a.orgId}`;
    const s = (await list(tx, 'settings'))[0];
    await tx`update settings set data=data||'{"budgetUsd":0.01}'::jsonb where id=${s.id} and org_id=${a.orgId}`;
  });
  await tick();
  await tenant(a, async (tx) => {
    assert.equal((await list(tx, 'calls', contact)).length, 0);
    const [j] = await tx`select * from jobs where id=${jobId} and org_id=${a.orgId}`;
    assert.equal(j.state, 'failed');
    assert.match(j.error, /spend cap/);
    await tx`update settings set data=data||'{"budgetUsd":100}'::jsonb where org_id=${a.orgId}`;
  });
});

test('a started timestamp without connection evidence is unknown, not provider success', async () => {
  await tenant(a, async (tx) => {
    const call = await insert(
      tx,
      'calls',
      { status: 'queued', providerConnected: null, simulated: true },
      leadId,
    );
    await applyCallEvent(
      tx,
      call,
      {
        type: 'end-of-call-report',
        startedAt: '2026-12-14T01:00:00Z',
        endedAt: '2026-12-14T01:00:01Z',
      },
      'unknown-connection-fixture',
    );
    const saved = await get(tx, 'calls', call.id);
    assert.equal(saved.data.providerConnected, null);
    assert.equal(saved.data.humanContact, undefined);
  });
});
