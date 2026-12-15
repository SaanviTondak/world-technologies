import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { type Context, type Data, type Entity } from './types';
import { type Tx, tenant, get, list, insert, patch, lockOrg, writeAccess } from './db';
import { mode, required } from './config';
import { settings, enqueue, createLead } from './domain';
import { policy, autopilotAction } from './autopilot';
import {
  discoveryUrl,
  hostKey,
  extractBusiness,
  fetchRobots,
  robotsRules,
  fetchDiscoveryPage,
  searchBusinesses,
  discoveryFixture,
} from './discovery-web';
export const discoverySource = 'Web discovery';
export const discoverySchema = z
  .object({
    enabled: z.boolean(),
    queries: z
      .array(
        z
          .string()
          .trim()
          .min(5)
          .max(300)
          .refine((v) => v.split(/\s+/).length <= 75),
      )
      .max(3),
    seeds: z.array(z.string().transform(discoveryUrl)).max(10),
    directories: z.array(z.string().transform(discoveryUrl)).max(5).default([]),
    terms: z.array(z.string().trim().min(2).max(80)).min(1).max(15),
    excludedDomains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9.-]+$/),
      )
      .max(30),
    maxPages: z.number().int().min(1).max(50),
    maxLeads: z.number().int().min(1).max(20),
    intervalHours: z.number().int().min(24).max(720),
    autoAdmit: z.boolean(),
    basis: z.string().trim().max(500),
    sourceReview: z.boolean(),
    searchEstimateUsd: z.number().min(0).max(5),
    searchBudgetUsd: z.number().positive().max(20),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (!d.queries.length && !d.seeds.length && !d.directories.length)
      ctx.addIssue({ code: 'custom', message: 'Add at least one search query or seed URL' });
    if (d.queries.length && d.searchEstimateUsd <= 0)
      ctx.addIssue({
        code: 'custom',
        message: 'Set a positive per-request USD estimate from your search account plan',
      });
    if (d.enabled && !d.sourceReview)
      ctx.addIssue({
        code: 'custom',
        message: 'Review source access and crawler use before enabling',
      });
    if (d.autoAdmit && d.basis.length < 10)
      ctx.addIssue({
        code: 'custom',
        message: 'Automatic admission needs a reviewed business phone contact basis',
      });
  });
export type DiscoveryPolicy = z.infer<typeof discoverySchema> & { version: number };
export async function discoveryPolicy(tx: Tx) {
  return (await settings(tx)).data.discovery as DiscoveryPolicy | undefined;
}
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
function excluded(url: string, cfg: DiscoveryPolicy) {
  const host = hostKey(url);
  return cfg.excludedDomains.some((h) => host === h || host.endsWith('.' + h));
}
async function queueCycle(tx: Tx, cfg: DiscoveryPolicy, key: string, when = new Date()) {
  return enqueue(
    tx,
    'discover-cycle',
    undefined,
    { discovery: true, version: cfg.version },
    `discovery-cycle:${key}`,
    when,
  );
}
async function queuePage(
  tx: Tx,
  run: Entity,
  cfg: DiscoveryPolicy,
  value: string,
  directory = false,
  depth = 0,
) {
  let url: string;
  try {
    url = discoveryUrl(value);
  } catch {
    return;
  }
  if (excluded(url, cfg)) return;
  const [count] =
    await tx`select count(*)::int as n from jobs where org_id=current_setting('app.org_id')::uuid and kind='discover-page' and payload->>'runId'=${run.id}`;
  if (count.n >= cfg.maxPages) return;
  await enqueue(
    tx,
    'discover-page',
    undefined,
    { discovery: true, version: cfg.version, runId: run.id, url, directory, depth },
    `discovery-page:${run.id}:${digest(url)}`,
  );
}
async function admitProspect(tx: Tx, prospect: Entity, cfg: DiscoveryPolicy, manual = false) {
  if (prospect.contact_id || ['Rejected', 'Suppressed', 'Duplicate'].includes(prospect.data.status))
    return prospect;
  if (
    !prospect.data.singapore ||
    !prospect.data.matched?.length ||
    !prospect.data.phone ||
    !prospect.data.companyNamed
  )
    throw new Error(
      'Admission needs company-name and Singapore/industry evidence and a public business phone',
    );
  const agent = await policy(tx);
  if (!agent?.sources.includes(discoverySource) || agent.enquirySources.includes(discoverySource))
    throw new Error('Add Web discovery as a cold source in the agent objective first');
  if (!cfg.sourceReview) throw new Error('Review source access and business contact use first');
  const d = prospect.data;
  const existing = (await list(tx, 'contacts')).find((c) => c.data.discoveryHost === d.host);
  if (existing)
    return patch(tx, 'prospects', prospect.id, {
      status: 'Duplicate',
      existingContactId: existing.id,
    });
  // A shared switchboard never merges separate people. Review contact collisions instead.
  const collision = (await list(tx, 'contacts')).find(
    (c) => (d.phone && c.data.phone === d.phone) || (d.email && c.data.email === d.email),
  );
  if (collision)
    return patch(tx, 'prospects', prospect.id, {
      status: 'Needs review',
      reason: 'Contact endpoint already exists; no people were merged',
    });
  const suppressed = (await list(tx, 'suppressions')).some(
    (s) =>
      ['all', 'phone'].includes(s.data.channel) &&
      ((d.phone && s.data.phone === d.phone) || (d.email && s.data.email === d.email)),
  );
  if (suppressed)
    return patch(tx, 'prospects', prospect.id, {
      status: 'Suppressed',
      reason: 'Existing suppression matches this public contact',
    });
  if (d.simulated !== (mode() === 'demo'))
    throw new Error('Prospect environment does not match current mode');
  if (cfg.basis.length < 10)
    throw new Error('Set a reviewed business phone basis in discovery rules');
  const lead = await createLead(tx, {
    company: d.company,
    name: 'Business enquiries (website)',
    phone: d.phone,
    email: d.email,
    source: discoverySource,
    industry: d.matched.join(', ').slice(0, 100),
    location: 'Singapore (website evidence)',
    service: 'Water requirements to qualify',
    voicePermission: true,
    emailPermission: false,
    smsPermission: false,
    basis: cfg.basis,
    tags: 'Website business contact',
  });
  await patch(tx, 'contacts', lead.id, {
    discoveryHost: d.host,
    prospectId: prospect.id,
    sourceUrls: d.sourceUrls,
    sourceEvidence: d.evidence,
    contactBasisSource: 'Standing operator-reviewed discovery policy',
    discoveryPolicyVersion: cfg.version,
  });
  // The contact-linked prospect is erased with its lead; the retained suppression still blocks re-admission.
  await tx`update prospects set contact_id=${lead.id} where org_id=current_setting('app.org_id')::uuid and id=${prospect.id}`;
  return patch(tx, 'prospects', prospect.id, {
    status: 'Admitted',
    admittedAt: new Date().toISOString(),
    admission: manual ? 'Staff review' : 'Standing policy',
    reason: 'Cold source admitted; email and SMS remain unpermitted',
  });
}
export async function discoveryAction(ctx: Context, tx: Tx, input: Data): Promise<Data> {
  writeAccess(ctx);
  await lockOrg(tx);
  if (input.action === 'demoDiscovery') {
    writeAccess(ctx, true);
    if (mode() !== 'demo') throw new Error('Discovery demonstration is demo-only');
    let agent = await policy(tx);
    if (!agent) {
      await autopilotAction(ctx, tx, { action: 'demoAutopilot' });
      agent = (await policy(tx))!;
    }
    const { version: _v, ...rest } = agent;
    void _v;
    await autopilotAction(ctx, tx, {
      action: 'saveAutopilot',
      data: { ...rest, enabled: true, sources: [...new Set([...agent.sources, discoverySource])] },
    });
    const used = (await list(tx, 'contacts')).map((c) => c.data.phone);
    const number = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0')).find(
      (n) => !used.includes('+120255501' + n),
    );
    if (!number) throw new Error('Fictional phone pool exhausted; clear old demo contacts first');
    const tag = randomUUID().slice(0, 8) + '-' + number;
    const result = await discoveryAction(ctx, tx, {
      action: 'saveDiscovery',
      data: {
        enabled: true,
        queries: [],
        seeds: [`https://factory-${tag}.example.test/`],
        directories: [],
        terms: ['food', 'manufacturing'],
        excludedDomains: [],
        maxPages: 5,
        maxLeads: 2,
        intervalHours: 24,
        autoAdmit: true,
        basis: 'Fictional business contact basis for included discovery simulation only',
        sourceReview: true,
        searchEstimateUsd: 0,
        searchBudgetUsd: 1,
      },
    });
    return { ...result, tag };
  }
  if (input.action === 'saveDiscovery') {
    writeAccess(ctx, true);
    const cfg = discoverySchema.parse(input.data);
    if (mode() === 'demo' && cfg.queries.length)
      throw new Error(
        'Demo uses fictional seed websites; real web search is available only in test/live',
      );
    if (
      mode() === 'demo' &&
      [...cfg.seeds, ...cfg.directories].some(
        (s) =>
          s !== 'https://directory.example.test/' &&
          !/^https:\/\/factory-[a-z0-9-]+\.example\.test\/$/.test(s),
      )
    )
      throw new Error('Demo cannot crawl real websites; use the included discovery demonstration');
    if (cfg.enabled && cfg.queries.length && mode() !== 'demo') required('BRAVE_SEARCH_API_KEY');
    if (cfg.autoAdmit) {
      const p = await policy(tx);
      if (!p) throw new Error('Set the agent objective before enabling automatic admission');
      if (p.enquirySources.includes(discoverySource))
        throw new Error('Web discovery must be a cold source, not an enquiry source');
      if (!p.sources.includes(discoverySource)) {
        const { version: _v, ...rest } = p;
        void _v;
        await autopilotAction(ctx, tx, {
          action: 'saveAutopilot',
          data: { ...rest, sources: [...p.sources, discoverySource] },
        });
      }
    }
    const old = await discoveryPolicy(tx);
    const changed =
      !old ||
      Object.keys(cfg)
        .filter((k) => k !== 'enabled')
        .some((k) => JSON.stringify((cfg as Data)[k]) !== JSON.stringify((old as Data)[k]));
    const version = changed ? (old?.version || 0) + 1 : old!.version;
    const saved = { ...cfg, version };
    await patch(tx, 'settings', (await settings(tx)).id, { discovery: saved });
    if (changed || !cfg.enabled) {
      await tx`update jobs set state='cancelled',error='Discovery paused or rules changed' where org_id=${ctx.orgId} and state='queued' and payload->>'discovery'='true'`;
      for (const run of (await list(tx, 'discovery_runs')).filter(
        (r) => r.data.status === 'Running',
      ))
        await patch(tx, 'discovery_runs', run.id, {
          status: 'Cancelled',
          reason: 'Discovery paused or rules changed',
        });
    }
    if (cfg.enabled && (changed || !old?.enabled)) await queueCycle(tx, saved, randomUUID());
    return { ok: true, version };
  }
  const cfg = await discoveryPolicy(tx);
  if (!cfg) throw new Error('Configure prospect discovery first');
  if (input.action === 'runDiscovery') {
    writeAccess(ctx, true);
    if (!cfg.enabled) throw new Error('Enable discovery first');
    const [pending] =
      await tx`select id from jobs where org_id=${ctx.orgId} and kind like 'discover-%' and state in ('queued','leased','ambiguous') and run_at<=now()`;
    if (pending) return { ok: true, alreadyQueued: true };
    // Manual runs do not create a new recurrence chain.
    await enqueue(
      tx,
      'discover-cycle',
      undefined,
      { discovery: true, version: cfg.version, manual: true },
      `discovery-manual:${randomUUID()}`,
    );
    return { ok: true };
  }
  if (input.action === 'resolveDiscoveryJob') {
    writeAccess(ctx, true);
    const note = z.string().trim().min(10).max(500).parse(input.note);
    const [j] =
      await tx`select * from jobs where org_id=${ctx.orgId} and id=${z.uuid().parse(input.id)} for update`;
    if (!j || !j.kind.startsWith('discover-') || j.state !== 'ambiguous')
      throw new Error('Only ambiguous discovery work can be acknowledged');
    await tx`update jobs set state='cancelled',error='Operator reviewed provider acceptance; no request repeated',updated_at=now() where id=${j.id} and org_id=${ctx.orgId}`;
    await insert(tx, 'audit_entries', {
      action: 'discovery.acceptance-reviewed',
      jobId: j.id,
      actor: ctx.userId,
      note,
      reservedEstimateRetained: true,
    });
    return { ok: true };
  }
  const p = await get(tx, 'prospects', z.uuid().parse(input.id));
  if (input.action === 'rejectProspect') {
    if (p.contact_id) throw new Error('Already admitted; suppress the lead to stop outreach');
    return patch(tx, 'prospects', p.id, {
      status: 'Rejected',
      reason: 'Staff excluded this business from discovery',
    });
  }
  if (input.action === 'admitProspect') {
    writeAccess(ctx, true);
    if (excluded(p.data.url, cfg)) throw new Error('Domain excluded by current discovery policy');
    return admitProspect(tx, p, cfg, true);
  }
  throw new Error('Unknown discovery action');
}
async function finishDiscovery(tx: Tx, job: Data, error?: string, ambiguous = false) {
  await tx`update jobs set state=${ambiguous ? 'ambiguous' : error ? 'failed' : 'succeeded'},error=${error || null},lease_until=null,updated_at=now() where org_id=current_setting('app.org_id')::uuid and id=${job.id}`;
  if (!job.payload.runId) return;
  const run = await get(tx, 'discovery_runs', job.payload.runId);
  const [c] =
    await tx`select count(*) filter(where state in ('queued','leased'))::int as pending,count(*) filter(where state in ('failed','ambiguous'))::int as failed from jobs where org_id=current_setting('app.org_id')::uuid and payload->>'runId'=${run.id}`;
  if (!c.pending && run.data.status === 'Running')
    await patch(tx, 'discovery_runs', run.id, {
      status: c.failed ? 'Completed with issues' : 'Completed',
      finishedAt: new Date().toISOString(),
    });
}
export async function processDiscovery(ctx: Context, job: Data) {
  let cfg: DiscoveryPolicy | undefined;
  let paidSearchStarted = false;
  try {
    const ready = await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      const [stored] =
        await tx`select state from jobs where id=${job.id} and org_id=${ctx.orgId} for update`;
      if (!stored || !['queued', 'leased'].includes(stored.state)) return false;
      const [org] = await tx`select mode from organisations where id=${ctx.orgId}`;
      if (org?.mode !== mode()) throw new Error('Organisation mode does not match process mode');
      cfg = await discoveryPolicy(tx);
      if (!cfg?.enabled || cfg.version !== job.payload.version) {
        await tx`update jobs set state='cancelled',error='Discovery paused or policy changed',lease_until=null where id=${job.id} and org_id=${ctx.orgId}`;
        return false;
      }
      if ((await settings(tx)).data.stopOutreach) {
        await tx`update jobs set state='queued',run_at=now()+interval '60 seconds',lease_until=null,error='Global stop is enabled' where id=${job.id} and org_id=${ctx.orgId}`;
        return false;
      }
      if (job.kind === 'discover-cycle') {
        const recent = (await list(tx, 'discovery_runs')).find(
          (r) => Date.now() - new Date(r.created_at).getTime() < cfg!.intervalHours * 3600000,
        );
        if (recent && mode() !== 'demo') {
          if (!job.payload.manual)
            await queueCycle(
              tx,
              cfg,
              `deferred:${job.id}`,
              new Date(new Date(recent.created_at).getTime() + cfg.intervalHours * 3600000),
            );
          await finishDiscovery(tx, job, 'Discovery interval has not elapsed; no requests made');
          return false;
        }
        const run = await insert(tx, 'discovery_runs', {
          status: 'Running',
          policyVersion: cfg.version,
          simulated: mode() === 'demo',
          pages: 0,
          found: 0,
          admitted: 0,
          searchReservedUsd: 0,
        });
        const p = { discovery: true, version: cfg.version, runId: run.id };
        for (const [i, q] of cfg.queries.entries())
          await enqueue(
            tx,
            'discover-search',
            undefined,
            { ...p, query: q, offset: Math.floor(Date.now() / (cfg.intervalHours * 3600000)) % 10 },
            `discovery-search:${run.id}:${i}`,
          );
        for (const url of cfg.seeds) await queuePage(tx, run, cfg, url);
        for (const url of cfg.directories) await queuePage(tx, run, cfg, url, true);
        if (!job.payload.manual)
          await queueCycle(
            tx,
            cfg,
            `next:${job.id}`,
            new Date(Date.now() + cfg.intervalHours * 3600000),
          );
        await finishDiscovery(tx, { ...job, payload: { ...job.payload, runId: run.id } });
        return false;
      }
      if (job.kind === 'discover-search') {
        if (mode() === 'demo') throw new Error('Demo cannot use paid search');
        required('BRAVE_SEARCH_API_KEY');
        const run = await get(tx, 'discovery_runs', job.payload.runId);
        const s = (await settings(tx)).data;
        const total = (await list(tx, 'usage')).reduce(
          (n, u) => n + Number(u.data.actualUsd ?? u.data.reservedUsd ?? 0),
          0,
        );
        if (
          (run.data.searchReservedUsd || 0) + cfg.searchEstimateUsd > cfg.searchBudgetUsd ||
          total + cfg.searchEstimateUsd > s.budgetUsd
        )
          throw new Error('Discovery USD estimate would exceed the search or organisation budget');
        await insert(tx, 'usage', {
          discoveryRunId: run.id,
          discoveryJobId: job.id,
          reservedUsd: cfg.searchEstimateUsd,
          actualUsd: null,
          currency: 'USD',
          kind: 'web-search',
          note: 'Operator estimate; billed cost unavailable',
        });
        await patch(tx, 'discovery_runs', run.id, {
          searchReservedUsd: (run.data.searchReservedUsd || 0) + cfg.searchEstimateUsd,
        });
        return true;
      }
      return true;
    });
    if (!ready || !cfg) return;
    const config = cfg;
    if (job.kind === 'discover-search') {
      // No blind retry after an accepted or timed-out paid search.
      paidSearchStarted = true;
      const urls = await searchBusinesses(job.payload.query, job.payload.offset);
      await tenant(ctx, async (tx) => {
        await lockOrg(tx);
        const current = await discoveryPolicy(tx);
        if (
          current?.enabled &&
          current.version === config.version &&
          !(await settings(tx)).data.stopOutreach
        ) {
          const run = await get(tx, 'discovery_runs', job.payload.runId);
          for (const url of urls) await queuePage(tx, run, config, url);
        }
        await finishDiscovery(tx, job);
      });
      return;
    }
    const url = discoveryUrl(job.payload.url),
      origin = new URL(url).origin;
    const host = await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      const rows = await list(tx, 'crawl_hosts');
      let h = rows.find((h) => h.data.host === new URL(url).hostname);
      if (!h) h = await insert(tx, 'crawl_hosts', { host: new URL(url).hostname, nextAt: null });
      if (h.data.nextAt && new Date(h.data.nextAt).getTime() > Date.now()) {
        await tx`update jobs set state='queued',run_at=${new Date(h.data.nextAt)},lease_until=null where id=${job.id} and org_id=${ctx.orgId}`;
        return null;
      }
      await patch(tx, 'crawl_hosts', h.id, { nextAt: new Date(Date.now() + 30000).toISOString() });
      return h;
    });
    if (!host) return;
    let rules = host.data.robots;
    const freshRobots =
      typeof rules !== 'string' || Date.now() - new Date(host.data.robotsAt).getTime() > 86400000;
    if (freshRobots)
      rules = mode() === 'demo' ? 'User-agent: *\nAllow: /' : await fetchRobots(origin);
    const delay = robotsRules(origin, rules, url);
    await tenant(ctx, async (tx) => {
      await patch(tx, 'crawl_hosts', host!.id, {
        robots: rules,
        robotsAt: freshRobots ? new Date().toISOString() : host.data.robotsAt,
        nextAt: new Date(Date.now() + delay * 1000).toISOString(),
      });
      if (freshRobots && mode() !== 'demo')
        await tx`update jobs set state='queued',run_at=now()+${delay}*interval '1 second',lease_until=null where org_id=${ctx.orgId} and id=${job.id}`;
    });
    if (freshRobots && mode() !== 'demo') return;
    // Re-check pause after robots fetch, before fetching the target page.
    const allowed = await tenant(ctx, async (tx) => {
      const c = await discoveryPolicy(tx);
      return c?.enabled && c.version === config.version && !(await settings(tx)).data.stopOutreach;
    });
    if (!allowed) {
      await tenant(ctx, (tx) => finishDiscovery(tx, job, 'Discovery paused before page fetch'));
      return;
    }
    const html = mode() === 'demo' ? discoveryFixture(url) : await fetchDiscoveryPage(url);
    const result = extractBusiness(html, url, config.terms);
    await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      const current = await discoveryPolicy(tx);
      const run = await get(tx, 'discovery_runs', job.payload.runId);
      if (
        !current?.enabled ||
        current.version !== config.version ||
        (await settings(tx)).data.stopOutreach
      ) {
        await finishDiscovery(tx, job, 'Discovery paused; response discarded');
        return;
      }
      await patch(tx, 'discovery_runs', run.id, { pages: (run.data.pages || 0) + 1 });
      let prospect = (await list(tx, 'prospects')).find((p) => p.data.host === result.host);
      if (
        !job.payload.directory &&
        !result.isDirectory &&
        ((result.singapore && result.matched.length) || (prospect && result.hasContact))
      ) {
        const evidence = {
          url,
          excerpt: result.evidence,
          publicPhone: result.phone || null,
          roleEmail: result.email || null,
          observedCompany: result.company,
          observedAt: new Date().toISOString(),
        };
        if (!prospect) {
          prospect = await insert(tx, 'prospects', {
            ...result,
            links: undefined,
            sourceUrls: [url],
            evidence: [evidence],
            status: 'Needs review',
            reason:
              'Website industry and Singapore signals matched; requirements remain unqualified',
            simulated: mode() === 'demo',
            runId: run.id,
          });
          await patch(tx, 'discovery_runs', run.id, { found: (run.data.found || 0) + 1 });
        } else if (
          !['Rejected', 'Suppressed', 'Admitted', 'Duplicate'].includes(prospect.data.status)
        ) {
          prospect = await patch(tx, 'prospects', prospect.id, {
            company: prospect.data.companyNamed ? prospect.data.company : result.company,
            companyNamed: prospect.data.companyNamed || result.companyNamed,
            phone: prospect.data.phone || result.phone,
            email: prospect.data.email || result.email,
            lastSeenAt: new Date().toISOString(),
            sourceUrls: [...new Set([...prospect.data.sourceUrls, url])].slice(0, 10),
            evidence: [...prospect.data.evidence, evidence].slice(-10),
          });
        }
        if (
          config.autoAdmit &&
          (run.data.admitted || 0) < config.maxLeads &&
          prospect.data.status === 'Needs review'
        ) {
          try {
            const admitted = await admitProspect(tx, prospect, config);
            if (admitted.data.status === 'Admitted')
              await patch(tx, 'discovery_runs', run.id, { admitted: (run.data.admitted || 0) + 1 });
          } catch (e) {
            await patch(tx, 'prospects', prospect.id, {
              reason: e instanceof Error ? e.message : 'Admission requires review',
            });
          }
        }
      }
      for (const link of result.links) {
        if (job.payload.depth >= 2) break;
        const same = hostKey(link) === result.host;
        if (same && /contact|about|company|enquir/i.test(new URL(link).pathname))
          await queuePage(tx, run, config, link, !!job.payload.directory, job.payload.depth + 1);
        else if (!same && job.payload.directory)
          await queuePage(tx, run, config, new URL(link).origin + '/', false, 0);
      }
      await finishDiscovery(tx, job);
    });
  } catch (e) {
    await tenant(ctx, async (tx) => {
      await lockOrg(tx);
      await finishDiscovery(
        tx,
        job,
        e instanceof Error ? e.message.slice(0, 400) : 'Discovery failed',
        paidSearchStarted,
      );
    });
  }
}
