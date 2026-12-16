import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { type Tx, sql, get, list, insert, patch, lockOrg, writeAccess } from './db';
import { type Context, type Entity, type Data } from './types';
import { settings, enqueue, eligibility, isSuppressed, createLead } from './domain';
import { mode, readiness } from './config';
import { nextWindow } from './scheduling';
import { csvPreview } from './validation';
export const autopilotSchema = z
  .object({
    enabled: z.boolean(),
    objective: z.string().trim().min(10).max(2000),
    sources: z.array(z.string().trim().min(1).max(200)).min(1).max(30),
    enquirySources: z.array(z.string().trim().min(1).max(200)).max(30),
    agentVersionId: z.uuid(),
    campaignBudgetUsd: z.number().positive().max(1000),
    maxAttempts: z.number().int().min(1).max(4),
    retryHours: z.number().min(24).max(720),
    templateIds: z.array(z.uuid()).max(10),
    autoBook: z.boolean(),
    maxMessages: z.number().int().min(1).max(5),
  })
  .strict();
export async function policy(tx: Tx) {
  return (await settings(tx)).data.autopilot as
    (z.infer<typeof autopilotSchema> & { version: number }) | undefined;
}
export async function agentEvent(tx: Tx, contactId: string, eventKey: string, input: Data = {}) {
  const cfg = await policy(tx);
  if (!cfg?.enabled) return;
  return enqueue(tx, 'supervise', contactId, { ...input, eventKey }, `supervise:${eventKey}`);
}
export async function caseFor(tx: Tx, lead: Entity) {
  return (
    (await list(tx, 'agent_cases', lead.id))[0] ||
    (await insert(
      tx,
      'agent_cases',
      { state: 'Ready', owner: 'agent', reason: 'Awaiting evaluation' },
      lead.id,
    ))
  );
}
async function decide(
  tx: Tx,
  lead: Entity,
  eventKey: string,
  state: string,
  reason: string,
  action: string,
  extra: Data = {},
) {
  const c = await caseFor(tx, lead);
  await patch(tx, 'agent_cases', c.id, { state, reason, nextAction: action, ...extra });
  await insert(tx, 'agent_decisions', { eventKey, state, reason, action, ...extra }, lead.id);
}
export async function handoff(tx: Tx, lead: Entity, eventKey: string, reason: string) {
  const c = await caseFor(tx, lead);
  await decide(tx, lead, eventKey, 'Needs human', reason, 'Human decision required', {
    owner: 'human',
  });
  if (
    !(await list(tx, 'tasks', lead.id)).some((t) => t.data.agentHandoff && t.data.status === 'Open')
  )
    await insert(
      tx,
      'tasks',
      {
        title: reason,
        status: 'Open',
        owner: lead.data.owner || 'Unassigned',
        dueAt: new Date().toISOString(),
        agentHandoff: true,
        caseId: c.id,
      },
      lead.id,
    );
  await tx`update jobs set state='cancelled',error='Human handoff owns this contact' where org_id=current_setting('app.org_id')::uuid and contact_id=${lead.id} and state='queued' and payload->>'autopilot'='true'`;
}
async function managedCampaign(
  tx: Tx,
  lead: Entity,
  cfg: NonNullable<Awaited<ReturnType<typeof policy>>>,
) {
  const type = cfg.enquirySources.includes(lead.data.source) ? 'enquiry' : 'cold';
  let c = (await list(tx, 'campaigns')).find(
    (c) => c.data.autopilotVersion === cfg.version && c.data.type === type,
  );
  if (!c) {
    const s = (await settings(tx)).data;
    c = await insert(tx, 'campaigns', {
      name: `Agent · ${type === 'enquiry' ? 'Enquiry response' : 'Business introduction'} · v${cfg.version}`,
      description: cfg.objective,
      type,
      status: 'Running',
      agentVersionId: cfg.agentVersionId,
      autopilotVersion: cfg.version,
      budgetUsd: cfg.campaignBudgetUsd,
      concurrency: 1,
      retryLimit: cfg.maxAttempts - 1,
      retryHours: cfg.retryHours,
      startHour: s.startHour ?? 9,
      endHour: s.endHour ?? 18,
      weekdays: s.weekdays || [1, 2, 3, 4, 5],
      timezone: s.timezone || 'Asia/Singapore',
      exclusionDates: s.exclusionDates || [],
    });
  }
  await tx`insert into campaign_memberships(org_id,contact_id,data) values(current_setting('app.org_id')::uuid,${lead.id},${sql.json({ campaignId: c.id, managedBy: 'agent' })}) on conflict do nothing`;
  return c;
}
export async function supervise(tx: Tx, contactId: string, payload: Data) {
  await lockOrg(tx);
  const cfg = await policy(tx);
  if (!cfg?.enabled) return;
  const lead = await get(tx, 'contacts', contactId);
  if (lead.data.voiceTest || !cfg.sources.includes(lead.data.source)) return;
  const key = String(payload.eventKey);
  if ((await list(tx, 'agent_decisions', contactId)).some((d) => d.data.eventKey === key)) return;
  const c = await caseFor(tx, lead);
  if (await isSuppressed(tx, lead)) {
    await decide(tx, lead, key, 'Suppressed', 'Contact has opted out', 'No further outreach');
    return;
  }
  if (c.data.owner === 'human') return;
  const s = (await settings(tx)).data;
  if (s.stopOutreach) {
    await decide(tx, lead, key, 'Blocked', 'Global stop is enabled', 'Wait for operator to resume');
    return;
  }
  if (mode() !== 'demo' && !s.activated) {
    await decide(
      tx,
      lead,
      key,
      'Blocked',
      'Live provider setup or operator activation is incomplete',
      'Complete integration setup',
    );
    return;
  }
  if (['Closed', 'Won', 'Suppressed'].includes(lead.data.stage)) {
    await decide(tx, lead, key, 'Completed', 'Lead is closed', 'No further outreach');
    return;
  }
  if (
    !payload.kind &&
    !payload.requestedCallback &&
    !lead.data.voicePermission &&
    cfg.enquirySources.includes(lead.data.source) &&
    (lead.data.emailPermission || lead.data.smsPermission)
  ) {
    const channel = lead.data.emailPermission ? 'email' : 'sms';
    const prior = (await list(tx, 'messages', lead.id)).find((m) => m.data.agentInitialResponse);
    if (prior) {
      await decide(
        tx,
        lead,
        key,
        'Waiting',
        'An enquiry response already exists',
        'Monitor existing response',
      );
      return;
    }
    if (
      /quote|price|safety|diagnos|compliance|guarantee|emergency/i.test(
        String(lead.data.painPoints || ''),
      )
    ) {
      await handoff(tx, lead, key, 'Enquiry needs engineering or commercial expertise');
      return;
    }
    const template = (await list(tx, 'templates')).find(
      (t) => cfg.templateIds.includes(t.id) && t.data.approved && t.data.channel === channel,
    );
    if (!template) {
      await decide(
        tx,
        lead,
        key,
        'Blocked',
        'No approved response for the requested enquiry channel',
        'Approve a reusable response',
      );
      return;
    }
    const message = await insert(
      tx,
      'messages',
      {
        channel,
        direction: 'outbound',
        status: 'scheduled',
        subject: 'Your World Technologies enquiry',
        body: template.data.body,
        templateId: template.id,
        autopilot: true,
        agentInitialResponse: true,
        simulated: mode() === 'demo',
      },
      lead.id,
    );
    await enqueue(
      tx,
      'send',
      lead.id,
      { messageId: message.id, autopilot: true, policyVersion: cfg.version },
      `send:${message.id}`,
    );
    await decide(
      tx,
      lead,
      key,
      'Working',
      'Enquirer requested a written response; no phone permission was assumed',
      'Respond using requested channel',
      { messageId: message.id },
    );
    return;
  }
  if (!payload.kind && !payload.requestedCallback) {
    const previous = (await list(tx, 'calls', lead.id)).find(
      (c) =>
        c.data.autopilot && c.data.status === 'ended' && c.data.analysis?.humanContact === true,
    );
    if (previous) {
      payload = { ...payload, kind: 'call', callId: previous.id };
    }
  }
  if (payload.kind === 'reply') {
    const message = await get(tx, 'messages', payload.messageId);
    const text = String(message.data.body || '').trim();
    if (/^(thanks|thank you|received|noted|okay|ok)[!.\s]*$/i.test(text)) {
      await decide(
        tx,
        lead,
        key,
        'Completed',
        'Acknowledgement received; no action requested',
        'No reply needed',
      );
      return;
    }
    if (/^(no thanks|not interested|not required)[!.\s]*$/i.test(text)) {
      await patch(tx, 'contacts', lead.id, { stage: 'Closed' });
      await decide(
        tx,
        lead,
        key,
        'Completed',
        'Prospect declined further discussion',
        'Stop this outreach',
      );
      return;
    }
    if (
      /\b(send|information|services|offer|brochure)\b/i.test(text) &&
      /\b(please|can you|could you|what|send)\b/i.test(text) &&
      !/quote|price|safety|diagnos|compliance|guarantee|emergency/i.test(text)
    ) {
      const channel = message.data.channel;
      const template = (await list(tx, 'templates')).find(
        (t) => cfg.templateIds.includes(t.id) && t.data.approved && t.data.channel === channel,
      );
      if (!template) {
        await decide(
          tx,
          lead,
          key,
          'Blocked',
          'Requested information has no approved response template',
          'Approve a reusable information response',
        );
        return;
      }
      if (
        (await list(tx, 'messages', lead.id)).filter((m) => m.data.autopilot).length >=
        cfg.maxMessages
      ) {
        await handoff(tx, lead, key, 'Automatic message limit reached');
        return;
      }
      await insert(
        tx,
        'channel_preferences',
        {
          channel,
          permitted: true,
          purpose: 'Requested service-information response',
          source: 'inbound reply',
          evidence: text.slice(0, 1000),
          messageId: message.id,
        },
        lead.id,
      );
      await patch(tx, 'contacts', lead.id, { [channel + 'Permission']: true });
      const response = await insert(
        tx,
        'messages',
        {
          channel,
          direction: 'outbound',
          status: 'scheduled',
          body: template.data.body,
          subject: 'Requested service information',
          autopilot: true,
          templateId: template.id,
          simulated: mode() === 'demo',
        },
        lead.id,
      );
      await enqueue(
        tx,
        'send',
        lead.id,
        { messageId: response.id, autopilot: true, policyVersion: cfg.version },
        `send:${response.id}`,
      );
      await decide(
        tx,
        lead,
        key,
        'Working',
        'Customer requested information covered by approved facts',
        'Send requested information',
        { messageId: response.id },
      );
      return;
    }
    // A precise requested callback is a permitted action, not permission for other channels.
    const requested = text.match(
      /^please call me (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))[.!]?$/i,
    );
    if (requested) {
      const date = new Date(requested[1]);
      if (date > new Date() && lead.data.voicePermission) {
        payload.callbackAt = date.toISOString();
        payload.requestedCallback = true;
      } else {
        await handoff(tx, lead, key, 'Clarify callback time or missing phone permission');
        return;
      }
    } else {
      await handoff(tx, lead, key, 'Reply requires a human decision: ' + text.slice(0, 160));
      return;
    }
  }
  if (payload.kind === 'call') {
    const call = await get(tx, 'calls', payload.callId);
    const analysis = call.data.analysis;
    if (!analysis) {
      await handoff(tx, lead, key, 'Call analysis unavailable; review before further outreach');
      return;
    }
    if (['not_interested', 'wrong_number'].includes(analysis.outcome)) {
      await patch(tx, 'contacts', lead.id, { stage: 'Closed' });
      await decide(
        tx,
        lead,
        key,
        'Completed',
        `Call outcome: ${analysis.outcome}`,
        'Stop this outreach',
      );
      return;
    }
    if (analysis.outcome === 'unknown') {
      await handoff(tx, lead, key, 'Unclear call outcome; review evidence');
      return;
    }
    if (
      analysis.requestedNextAction &&
      /engineer|quotation|quote|proposal|safety|compliance|human|person|technical diagnosis/i.test(
        analysis.requestedNextAction,
      )
    ) {
      await handoff(tx, lead, key, analysis.requestedNextAction);
      return;
    }
    const callbacks =
      await tx`select id from jobs where org_id=current_setting('app.org_id')::uuid and contact_id=${lead.id} and kind='call' and state in ('queued','leased','ambiguous') and payload->>'requestedCallback'='true' limit 1`;
    if (callbacks.length) {
      await decide(
        tx,
        lead,
        key,
        'Waiting',
        'Requested callback is already scheduled',
        'Wait for requested callback',
      );
      return;
    }
    if (analysis.callbackAt) {
      payload.callbackAt = analysis.callbackAt;
      payload.requestedCallback = true;
    } else if (analysis.humanContact === true) {
      const channel = analysis.preferredChannel;
      const templates = await list(tx, 'templates');
      const template = templates.find(
        (t) =>
          cfg.templateIds.includes(t.id) &&
          t.data.approved &&
          t.data.channel === channel &&
          (t.data.outcomes || []).includes(analysis.outcome),
      );
      if (!['email', 'sms'].includes(channel) || !lead.data[channel + 'Permission']) {
        await handoff(
          tx,
          lead,
          key,
          'Customer needs follow-up but no permitted follow-up channel is recorded',
        );
        return;
      }
      if (!template) {
        await decide(
          tx,
          lead,
          key,
          'Blocked',
          'No approved template covers this outcome and channel',
          'Approve a reusable follow-up template',
        );
        return;
      }
      const messages = (await list(tx, 'messages', lead.id)).filter((m) => m.data.autopilot);
      if (messages.length >= cfg.maxMessages) {
        await handoff(tx, lead, key, 'Automatic message limit reached');
        return;
      }
      const prior = (await list(tx, 'messages', lead.id)).find(
        (m) => m.data.autopilot && m.data.callId === call.id,
      );
      if (prior) {
        await decide(
          tx,
          lead,
          key,
          'Waiting',
          'A follow-up already exists for this conversation',
          'Monitor existing follow-up',
          { messageId: prior.id },
        );
        return;
      }
      const message = await insert(
        tx,
        'messages',
        {
          channel,
          direction: 'outbound',
          status: 'scheduled',
          subject: 'Requested information from World Technologies',
          body: template.data.body,
          templateId: template.id,
          callId: call.id,
          autopilot: true,
          simulated: mode() === 'demo',
        },
        lead.id,
      );
      await enqueue(
        tx,
        'send',
        lead.id,
        { messageId: message.id, autopilot: true, policyVersion: cfg.version },
        `send:${message.id}`,
      );
      await decide(
        tx,
        lead,
        key,
        'Working',
        'Customer requested a permitted follow-up; using approved text',
        'Send requested information',
        { messageId: message.id },
      );
      return;
    }
  }
  if (mode() !== 'demo' && !readiness().find((x) => x.capability === 'voice')?.ready) {
    await decide(
      tx,
      lead,
      key,
      'Blocked',
      'Vapi voice setup is incomplete',
      'Complete voice setup',
    );
    return;
  }
  const campaign = await managedCampaign(tx, lead, cfg);
  if (campaign.data.status !== 'Running') {
    await decide(
      tx,
      lead,
      key,
      'Blocked',
      'Managed outreach queue has been paused or archived',
      'Wait for operator to resume',
    );
    return;
  }
  const calls = await list(tx, 'calls', lead.id);
  const requested = !!payload.requestedCallback;
  if (!requested && calls.length >= cfg.maxAttempts) {
    await decide(tx, lead, key, 'Completed', 'Attempt limit reached', 'No more unattended calls');
    return;
  }
  if (
    payload.callbackAt &&
    (!z.iso.datetime({ offset: true }).safeParse(payload.callbackAt).success ||
      new Date(payload.callbackAt) <= new Date())
  ) {
    await handoff(tx, lead, key, 'Callback time is invalid or in the past');
    return;
  }
  const reasons = await eligibility(tx, lead, campaign, new Date(), false, requested);
  const blocking = reasons.filter((r) => r !== 'Contact cooldown active');
  if (blocking.length) {
    await decide(
      tx,
      lead,
      key,
      'Blocked',
      blocking.join('; '),
      'Resolve source or contact eligibility',
    );
    return;
  }
  const pending =
    await tx`select id from jobs where org_id=current_setting('app.org_id')::uuid and contact_id=${lead.id} and kind='call' and state in ('queued','leased','ambiguous') limit 1`;
  if (pending.length) {
    await decide(
      tx,
      lead,
      key,
      'Waiting',
      'An existing call is queued, running or awaiting reconciliation',
      'Wait for existing call',
    );
    return;
  }
  let date = payload.callbackAt ? new Date(payload.callbackAt) : new Date();
  if (!requested && calls.length) {
    const last = Math.max(...calls.map((x) => new Date(x.created_at).getTime()));
    date = new Date(
      Math.max(date.getTime(), last + Math.max(cfg.retryHours, s.cooldownHours || 48) * 3600000),
    );
  }
  if (mode() !== 'demo' || calls.length || requested) date = nextWindow(date, s);
  await enqueue(
    tx,
    'call',
    lead.id,
    {
      campaignId: campaign.id,
      agentVersionId: cfg.agentVersionId,
      autopilot: true,
      policyVersion: cfg.version,
      requestedCallback: requested,
    },
    `agent-call:${lead.id}:${cfg.version}:${requested ? date.toISOString() : calls.length}`,
    date,
  );
  await decide(
    tx,
    lead,
    key,
    'Waiting',
    requested
      ? 'Customer requested a callback'
      : 'Eligible source and contact; agent selected the conversation queue',
    'Call and qualify',
    { campaignId: campaign.id, scheduledAt: date.toISOString() },
  );
}
export async function autopilotGuard(tx: Tx, payload: Data, contactId: string) {
  if (!payload.autopilot) return;
  const cfg = await policy(tx);
  const c = (await list(tx, 'agent_cases', contactId))[0];
  if (!cfg?.enabled || cfg.version !== payload.policyVersion || c?.data.owner === 'human')
    throw new Error('Agent paused, policy changed, or human took ownership');
  if (payload.messageId) {
    const message = await get(tx, 'messages', payload.messageId);
    if (message.contact_id !== contactId) throw new Error('Message is outside the active contact');
    const template = await get(tx, 'templates', message.data.templateId);
    if (
      !template.data.approved ||
      !cfg.templateIds.includes(template.id) ||
      template.data.body !== message.data.body
    )
      throw new Error('Approved response changed or was revoked before dispatch');
  }
}
export async function autopilotAction(ctx: Context, tx: Tx, input: Data) {
  writeAccess(ctx);
  await lockOrg(tx);
  if (input.action === 'demoAutopilot') {
    writeAccess(ctx, true);
    if (mode() !== 'demo') throw new Error('Agent demonstration is demo-only');
    const agent = (await list(tx, 'agent_versions'))[0];
    if (!agent) throw new Error('Seed an agent version first');
    const template = await insert(tx, 'templates', {
      name: 'Demo · requested service overview',
      channel: 'email',
      body: 'Thank you for requesting information. World Technologies offers water-treatment engineering, RO and UF equipment, maintenance, water audits and membrane cleaning. Please reply with your system and preferred discussion time.',
      approved: true,
      automationEnabled: false,
      outcomes: ['qualified', 'callback'],
    });
    await autopilotAction(ctx, tx, {
      action: 'saveAutopilot',
      data: {
        enabled: true,
        objective:
          'Qualify industrial water enquiries, send requested service information and hand engineering decisions to the team.',
        sources: ['Agent demo enquiries'],
        enquirySources: ['Agent demo enquiries'],
        agentVersionId: agent.id,
        campaignBudgetUsd: 30,
        maxAttempts: 2,
        retryHours: 48,
        templateIds: [template.id],
        autoBook: true,
        maxMessages: 3,
      },
    });
    const run = randomUUID().slice(0, 8);
    const ids = [];
    for (const [i, scenario] of ['information', 'engineering'].entries()) {
      const l = await createLead(tx, {
        company: `Agent demo ${scenario} ${run} (fictional)`,
        name: 'Demo facilities contact',
        phone: `+1202555018${i + 6}`,
        email: `${scenario}-${run}@example.test`,
        source: 'Agent demo enquiries',
        service: 'RO maintenance',
        voicePermission: true,
        basis: 'Fictional requested phone enquiry used only for this simulation',
      });
      await patch(tx, 'contacts', l.id, { agentDemoScenario: scenario });
      ids.push(l.id);
    }
    return { ids, run };
  }
  if (input.action === 'saveAutopilot') {
    writeAccess(ctx, true);
    const cfg = autopilotSchema.parse(input.data);
    await get(tx, 'agent_versions', cfg.agentVersionId);
    for (const id of cfg.templateIds) {
      const t = await get(tx, 'templates', id);
      if (!t.data.approved) throw new Error('Only approved templates may run automatically');
    }
    const old = await policy(tx);
    const changed =
      !old ||
      Object.keys(cfg)
        .filter((k) => k !== 'enabled')
        .some((k) => JSON.stringify((cfg as Data)[k]) !== JSON.stringify((old as Data)[k]));
    const version = changed ? (old?.version || 0) + 1 : old!.version;
    await patch(tx, 'settings', (await settings(tx)).id, { autopilot: { ...cfg, version } });
    if (changed)
      await tx`update jobs set state='cancelled',error='Agent policy changed' where org_id=${ctx.orgId} and state='queued' and payload->>'autopilot'='true'`;
    if (cfg.enabled)
      for (const l of await list(tx, 'contacts'))
        if (cfg.sources.includes(l.data.source))
          await agentEvent(tx, l.id, `policy:${version}:${l.id}:${randomUUID()}`);
    return { ok: true, version };
  }
  if (input.action === 'agentOwnership') {
    const lead = await get(tx, 'contacts', z.uuid().parse(input.id));
    const c = await caseFor(tx, lead);
    const owner = z.enum(['agent', 'human']).parse(input.owner);
    await patch(tx, 'agent_cases', c.id, {
      owner,
      state: owner === 'human' ? 'Needs human' : 'Ready',
      reason: owner === 'human' ? 'Staff took ownership' : 'Staff returned contact to agent',
    });
    await tx`update jobs set state='cancelled',error='Ownership changed' where org_id=${ctx.orgId} and contact_id=${lead.id} and state='queued' and payload->>'autopilot'='true'`;
    if (owner === 'agent') {
      for (const task of (await list(tx, 'tasks', lead.id)).filter(
        (t) => t.data.agentHandoff && t.data.status === 'Open',
      ))
        await patch(tx, 'tasks', task.id, { status: 'Completed' });
      await agentEvent(tx, lead.id, `resume:${randomUUID()}`);
    }
    return { ok: true };
  }
  if (input.action === 'admitBatch') {
    const cfg = await policy(tx);
    if (!cfg?.enabled) throw new Error('Enable an agent objective first');
    const d = z
      .object({
        csv: z.string(),
        source: z.string(),
        basis: z.string().trim().min(10).max(500),
        reviewed: z.literal(true),
      })
      .parse(input.data);
    if (!cfg.sources.includes(d.source))
      throw new Error('Source must be inside the approved objective');
    const rows = csvPreview(d.csv);
    if (rows.some((r) => r.errors.length))
      throw new Error('Correct CSV row errors before admission');
    const ids = [];
    for (const row of rows) {
      const l = await createLead(tx, {
        ...row.data,
        source: d.source,
        basis: d.basis,
        voicePermission: true,
      });
      ids.push(l.id);
    }
    return { count: ids.length, ids };
  }
  throw new Error('Unknown agent action');
}
