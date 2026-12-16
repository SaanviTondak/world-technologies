import './local-db-guard';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sql, tenant, insert, list, get, patch } from '../lib/db';
import { tables, type Context } from '../lib/types';
import { defaultAgent } from '../lib/agent';
import { createLead, incomingReply, suppress } from '../lib/domain';
import { autopilotAction, supervise, policy, autopilotGuard } from '../lib/autopilot';
import { tick } from '../worker/processor';
import { executeTool } from '../lib/tools';
const ctx: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' },
  other: Context = { orgId: randomUUID(), userId: randomUUID(), role: 'admin' };
let versionId = '',
  templateId = '';
const config = () => ({
  enabled: true,
  objective:
    'Qualify incoming water enquiries and send requested service information; escalate engineering.',
  sources: ['Approved enquiries', 'Reviewed businesses'],
  enquirySources: ['Approved enquiries'],
  agentVersionId: versionId,
  campaignBudgetUsd: 80,
  maxAttempts: 2,
  retryHours: 48,
  templateIds: [templateId],
  autoBook: true,
  maxMessages: 3,
});
async function lead(name: string, extra: Record<string, unknown> = {}) {
  return tenant(ctx, (tx) =>
    createLead(tx, {
      company: `${name} (fictional)`,
      name,
      phone: '+12025550188',
      email: `${name.toLowerCase().replaceAll(' ', '')}@example.test`,
      voicePermission: true,
      basis: 'Fictional explicit phone request',
      source: 'Approved enquiries',
      ...extra,
    }),
  );
}
async function drain() {
  for (let i = 0; i < 25; i++) {
    if (!(await tick())) break;
  }
}
before(async () => {
  for (const c of [ctx, other])
    await sql`insert into organisations(id,name,mode) values(${c.orgId},'Agent fixture','demo')`;
  await tenant(ctx, async (tx) => {
    await insert(tx, 'settings', {
      stopOutreach: false,
      activated: false,
      concurrency: 1,
      budgetUsd: 200,
      estimatedMinuteUsd: 0.2,
      cooldownHours: 48,
    });
    versionId = (
      await insert(tx, 'agent_versions', { ...defaultAgent, version: 1, published: true })
    ).id;
    templateId = (
      await insert(tx, 'templates', {
        name: 'Approved facts',
        channel: 'email',
        approved: true,
        body: defaultAgent.facts,
        outcomes: ['qualified', 'callback'],
      })
    ).id;
    await autopilotAction(ctx, tx, { action: 'saveAutopilot', data: config() });
  });
});
after(async () => {
  for (const c of [ctx, other]) {
    await sql`delete from jobs where org_id=${c.orgId}`;
    for (const t of tables.filter((t) => t !== 'contacts'))
      await sql`delete from ${sql(t)} where org_id=${c.orgId}`;
    await sql`delete from contacts where org_id=${c.orgId}`;
    await sql`delete from organisations where id=${c.orgId}`;
  }
  await sql.end();
});
test('one objective admits leads, creates queues, calls, captures preference and sends without human tasks', async () => {
  const l = await lead('Routine');
  await drain();
  await tenant(ctx, async (tx) => {
    const calls = await list(tx, 'calls', l.id);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].data.autopilot, true);
    assert.equal((await get(tx, 'contacts', l.id)).data.emailPermission, true);
    const messages = await list(tx, 'messages', l.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.status, 'simulated-delivered');
    assert.equal((await list(tx, 'tasks', l.id)).length, 0);
    const c = (await list(tx, 'agent_cases', l.id))[0];
    assert.equal(c.data.owner, 'agent');
    assert.equal(c.data.nextAction, 'Monitor replies');
    assert.equal((await list(tx, 'campaign_memberships', l.id)).length, 1);
  });
});
test('cold and enquiry sources automatically choose separate instruction queues', async () => {
  const l = await lead('Cold', { source: 'Reviewed businesses' });
  await drain();
  await tenant(ctx, async (tx) => {
    const call = (await list(tx, 'calls', l.id))[0];
    const campaign = await get(tx, 'campaigns', call.data.campaignId);
    assert.equal(campaign.data.type, 'cold');
    assert.equal((await list(tx, 'campaigns')).length, 2);
  });
});
test('source text does not invent consent and unapproved sources do not receive calls', async () => {
  const missing = await lead('No permission', { voicePermission: false });
  const outside = await lead('Outside', { source: 'Unapproved CSV' });
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'calls', missing.id)).length, 0);
    assert.equal((await list(tx, 'agent_cases', missing.id))[0].data.state, 'Blocked');
    assert.equal((await list(tx, 'calls', outside.id)).length, 0);
  });
});
test('engineering decisions produce one human handoff with the saved contact history', async () => {
  const l = await lead('Engineering');
  await tenant(ctx, (tx) => patch(tx, 'contacts', l.id, { agentDemoScenario: 'engineering' }));
  await drain();
  await tenant(ctx, async (tx) => {
    const c = (await list(tx, 'agent_cases', l.id))[0];
    assert.equal(c.data.owner, 'human');
    assert.equal(c.data.state, 'Needs human');
    assert.equal((await list(tx, 'tasks', l.id)).filter((t) => t.data.agentHandoff).length, 1);
    assert.equal((await list(tx, 'messages', l.id)).length, 0);
  });
});
test('acknowledgements resolve autonomously; ordinary information requests get approved responses', async () => {
  const l = await lead('Replies');
  await drain();
  await tenant(ctx, (tx) => incomingReply(tx, l, 'email', 'Thanks!', 'ack-' + randomUUID()));
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'tasks', l.id)).length, 0);
    assert.equal((await list(tx, 'agent_cases', l.id))[0].data.state, 'Completed');
    await incomingReply(
      tx,
      l,
      'email',
      'Please send information on your services',
      'info-' + randomUUID(),
    );
  });
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'messages', l.id)).filter((m) => m.data.autopilot).length, 2);
    assert.equal((await list(tx, 'tasks', l.id)).length, 0);
  });
});
test('unknown replies hand off, and opt-outs stop pending agent work immediately', async () => {
  const l = await lead('Unclear');
  await drain();
  await tenant(ctx, (tx) =>
    incomingReply(
      tx,
      l,
      'email',
      'The proposal has a technical discharge problem',
      'unclear-' + randomUUID(),
    ),
  );
  await drain();
  await tenant(ctx, async (tx) =>
    assert.equal((await list(tx, 'agent_cases', l.id))[0].data.owner, 'human'),
  );
  const stopped = await lead('Optout', { phone: '+12025550189' });
  await tenant(ctx, (tx) => suppress(tx, stopped, 'Stop now'));
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'calls', stopped.id)).length, 0);
    assert.equal((await list(tx, 'agent_cases', stopped.id))[0].data.state, 'Suppressed');
  });
});
test('pause/resume retains policy version and pending jobs; final guard forbids paused or taken-over dispatch', async () => {
  let version = 0;
  await tenant(ctx, async (tx) => {
    version = (await policy(tx))!.version;
    await autopilotAction(ctx, tx, {
      action: 'saveAutopilot',
      data: { ...config(), enabled: false },
    });
    assert.equal((await policy(tx))!.version, version);
    await assert.rejects(
      async () =>
        autopilotGuard(
          tx,
          { autopilot: true, policyVersion: version },
          (await list(tx, 'contacts'))[0].id,
        ),
      /paused/,
    );
  });
  const l = await lead('Paused');
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'calls', l.id)).length, 0);
    await autopilotAction(ctx, tx, { action: 'saveAutopilot', data: config() });
  });
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'calls', l.id)).length, 1);
    await autopilotAction(ctx, tx, { action: 'agentOwnership', id: l.id, owner: 'human' });
    await assert.rejects(
      () => autopilotGuard(tx, { autopilot: true, policyVersion: version }, l.id),
      /ownership/,
    );
  });
});
test('replayed supervisor work and policy resumes never send a second follow-up for the same call', async () => {
  const l = await lead('Dedup');
  await drain();
  await tenant(ctx, async (tx) => {
    const call = (await list(tx, 'calls', l.id))[0];
    await supervise(tx, l.id, { kind: 'call', callId: call.id, eventKey: 'repeat-analysis' });
    await supervise(tx, l.id, { kind: 'call', callId: call.id, eventKey: 'repeat-analysis' });
    await autopilotAction(ctx, tx, { action: 'saveAutopilot', data: config() });
  });
  await drain();
  await tenant(ctx, async (tx) =>
    assert.equal((await list(tx, 'messages', l.id)).filter((m) => m.data.autopilot).length, 1),
  );
});
test('requested callbacks are scheduled by the agent instead of becoming staff chores', async () => {
  const l = await lead('Callback');
  await drain();
  await tenant(ctx, async (tx) => {
    const call = (await list(tx, 'calls', l.id))[0];
    const due = new Date(Date.now() + 7 * 86400000).toISOString();
    const result = await executeTool(tx, call, {
      id: 'agent-callback-' + randomUUID(),
      function: {
        name: 'create_callback_task',
        arguments: { reason: 'Busy now, call later', dueAt: due, target: 'agent' },
      },
    });
    assert.equal(result.status, 'agent_callback_requested');
  });
  await drain();
  await tenant(ctx, async (tx) => {
    const jobs =
      await tx`select * from jobs where org_id=${ctx.orgId} and contact_id=${l.id} and kind='call' and state='queued'`;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].payload.requestedCallback, true);
    assert.equal((await list(tx, 'tasks', l.id)).length, 0);
    const call = (await list(tx, 'calls', l.id))[0];
    const result = await executeTool(tx, call, {
      id: 'human-request-' + randomUUID(),
      function: {
        name: 'create_callback_task',
        arguments: { reason: 'Please ask a human engineer to call', target: 'human' },
      },
    });
    assert.equal(result.status, 'human_callback_requested');
    assert.equal((await list(tx, 'agent_cases', l.id))[0].data.owner, 'human');
    assert.equal((await list(tx, 'tasks', l.id)).length, 1);
  });
});
test('tenant and role restrictions apply to agent policies and decisions', async () => {
  await assert.rejects(
    () =>
      tenant({ ...ctx, role: 'sales' }, (tx) =>
        autopilotAction({ ...ctx, role: 'sales' }, tx, { action: 'saveAutopilot', data: config() }),
      ),
    /admin/,
  );
  await tenant(other, async (tx) => {
    assert.equal((await list(tx, 'agent_cases')).length, 0);
    assert.equal((await list(tx, 'agent_decisions')).length, 0);
  });
});
test('one batch admission creates and schedules records without per-lead editing', async () => {
  await tenant(ctx, async (tx) => {
    await autopilotAction(ctx, tx, {
      action: 'admitBatch',
      data: {
        source: 'Approved enquiries',
        reviewed: true,
        basis: 'Fictional reviewed phone contact basis for batch',
        csv: 'company,name,email,phone\nBatch Example,Batch,batchexample@example.test,+12025550184',
      },
    });
  });
  await drain();
  await tenant(ctx, async (tx) => {
    const l = (await list(tx, 'contacts')).find((l) => l.data.name === 'Batch')!;
    assert.equal((await list(tx, 'calls', l.id)).length, 1);
  });
});

test('server-to-server intake authenticates, binds source/tenant, records evidence and deduplicates retries', async () => {
  const { NextRequest } = await import('next/server');
  const { POST } = await import('../app/api/intake/leads/route');
  process.env.APP_MODE = 'test';
  process.env.WORKSPACE_ORG_ID = ctx.orgId;
  process.env.INTAKE_SOURCE_NAME = 'Approved enquiries';
  process.env.INTAKE_API_TOKEN = 'fixture-intake-token-with-at-least-32-characters';
  await sql`update organisations set mode='test' where id=${ctx.orgId}`;
  const body = {
    eventId: 'source-enquiry-123',
    lead: {
      company: 'Intake fixture',
      name: 'Source caller',
      phone: '+12025550185',
      email: 'intake@example.test',
    },
    request: {
      voice: false,
      email: true,
      sms: false,
      evidence: 'Customer requested information by email on first-party form',
      at: new Date(Date.now() - 1000).toISOString(),
    },
  };
  const request = (token: string, payload: unknown = body) =>
    new NextRequest('https://workspace.example.org/api/intake/leads', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  try {
    assert.equal((await POST(request('wrong'))).status, 401);
    const first = await POST(request(process.env.INTAKE_API_TOKEN));
    assert.equal(first.status, 202, await first.clone().text());
    const a = await first.json();
    const second = await POST(request(process.env.INTAKE_API_TOKEN));
    assert.equal((await second.json()).id, a.id);
    assert.equal(
      (await POST(request(process.env.INTAKE_API_TOKEN, { ...body, orgId: other.orgId }))).status,
      400,
    );
    await tenant(ctx, async (tx) => {
      const l = await get(tx, 'contacts', a.id);
      assert.equal(l.data.source, 'Approved enquiries');
      assert.equal(l.data.voicePermission, false);
      assert.equal(l.data.emailPermission, true);
      assert.equal((await list(tx, 'channel_preferences', l.id)).length, 1);
    });
  } finally {
    process.env.APP_MODE = 'demo';
    await sql`update organisations set mode='demo' where id=${ctx.orgId}`;
  }
});

test('an email-only enquiry is answered without assuming phone permission or creating a campaign task', async () => {
  const l = await lead('Written enquiry', {
    phone: '',
    voicePermission: false,
    emailPermission: true,
  });
  await drain();
  await tenant(ctx, async (tx) => {
    assert.equal((await list(tx, 'calls', l.id)).length, 0);
    const messages = await list(tx, 'messages', l.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].data.status, 'simulated-delivered');
    assert.equal((await list(tx, 'tasks', l.id)).length, 0);
  });
});

test('a revoked response template is blocked again immediately before automatic dispatch', async () => {
  const l = await lead('Revoked response');
  await drain();
  await tenant(ctx, async (tx) => {
    const cfg = (await policy(tx))!;
    const m = (await list(tx, 'messages', l.id)).find((m) => m.data.autopilot)!;
    await patch(tx, 'templates', templateId, { approved: false });
    await assert.rejects(
      () =>
        autopilotGuard(tx, { autopilot: true, policyVersion: cfg.version, messageId: m.id }, l.id),
      /revoked/,
    );
    await patch(tx, 'templates', templateId, { approved: true });
  });
});

test('pausing an active agent call cannot bypass calendar policy through the legacy booking path', async () => {
  const l = await lead('Calendar policy');
  await drain();
  const keys = [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REFRESH_TOKEN',
    'GOOGLE_CALENDAR_ID',
  ];
  const previous = keys.map((k) => process.env[k]);
  try {
    await tenant(ctx, async (tx) => {
      const call = (await list(tx, 'calls', l.id))[0];
      await autopilotAction(ctx, tx, {
        action: 'saveAutopilot',
        data: { ...config(), enabled: false },
      });
      process.env.APP_MODE = 'test';
      keys.forEach((k) => (process.env[k] = 'fixture-only'));
      await executeTool(tx, call, {
        id: 'paused-booking-' + randomUUID(),
        function: {
          name: 'book_meeting',
          arguments: { start: new Date(Date.now() + 7 * 86400000).toISOString() },
        },
      });
      assert.equal(
        (
          await tx`select id from jobs where org_id=${ctx.orgId} and contact_id=${l.id} and kind='book'`
        ).length,
        0,
      );
      process.env.APP_MODE = 'demo';
      await autopilotAction(ctx, tx, { action: 'saveAutopilot', data: config() });
      const result = await executeTool(tx, call, {
        id: 'allowed-booking-' + randomUUID(),
        function: {
          name: 'book_meeting',
          arguments: { start: new Date(Date.now() + 8 * 86400000).toISOString() },
        },
      });
      assert.equal(result.confirmed, false);
      const [j] =
        await tx`select * from jobs where org_id=${ctx.orgId} and contact_id=${l.id} and kind='book'`;
      assert.equal(j.payload.autopilot, true);
    });
    await drain();
    await tenant(ctx, async (tx) =>
      assert.ok(
        (await list(tx, 'meetings', l.id)).some((m) => m.data.status === 'Simulated booking'),
      ),
    );
  } finally {
    process.env.APP_MODE = 'demo';
    keys.forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    });
  }
});
