'use client';
import { useState } from 'react';
import { Radar, Settings2, Play, Pause, ExternalLink } from 'lucide-react';
import { type Data, type Entity } from '@/lib/types';
import { Chip, Field, Modal, Empty } from './ui';
import { sgt } from '@/lib/scheduling';
export default function Discovery({
  data,
  act,
  openLead,
}: {
  data: Data;
  act: (input: Data, close?: boolean) => Promise<any>;
  openLead: (id: string) => void;
}) {
  const cfg = data.settings?.[0]?.data.discovery;
  const [editing, setEditing] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [reviewJob, setReviewJob] = useState<string | null>(null);
  const admin = data.context.role === 'admin',
    writable = data.context.role !== 'viewer',
    demo = data.mode === 'demo';
  const prospects: Entity[] = data.prospects || [],
    runs: Entity[] = data.discovery_runs || [];
  const ready = data.integrationStatus?.find((x: Data) => x.capability === 'discovery')?.ready;
  async function run(input: Data) {
    setBusy(true);
    try {
      const r = await act(input, false);
      if (r) {
        setEditing(false);
        setReviewJob(null);
        setNotice(
          input.action === 'demoDiscovery'
            ? 'Fictional website queued. Watch discovery create a prospect and lead, then pass it to the calling agent.'
            : r.alreadyQueued
              ? 'Discovery is already queued or running.'
              : 'Discovery updated. Changes and source evidence are saved.',
        );
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel discovery-panel" aria-label="Prospect discovery">
      <div className="panel-heading">
        <div>
          <div className="inline">
            <Radar size={20} />
            <h2>Find new prospects automatically</h2>
            <Chip tone={cfg?.enabled ? 'green' : 'slate'}>
              {cfg?.enabled ? 'Discovery enabled' : 'Discovery paused'}
            </Chip>
          </div>
          <p>
            Search → crawl business websites → check fit and duplicates → admit under your rules →
            agent outreach
          </p>
        </div>
        <div className="inline wrap">
          {demo && (
            <button
              className="btn primary"
              disabled={!admin || busy}
              onClick={() => void run({ action: 'demoDiscovery' })}
            >
              Try discovery demo
            </button>
          )}
          <button className="btn" disabled={!admin || busy} onClick={() => setEditing(true)}>
            <Settings2 size={15} />
            Discovery rules
          </button>
          {cfg && (
            <>
              <button
                className="btn"
                disabled={!admin || busy}
                onClick={() => {
                  const { version: _v, ...rest } = cfg;
                  void _v;
                  void run({ action: 'saveDiscovery', data: { ...rest, enabled: !cfg.enabled } });
                }}
              >
                {cfg.enabled ? <Pause size={15} /> : <Play size={15} />}
                {cfg.enabled ? 'Pause discovery' : 'Resume discovery'}
              </button>
              <button
                className="btn"
                disabled={!admin || busy || !cfg.enabled}
                onClick={() => void run({ action: 'runDiscovery' })}
              >
                Discover now
              </button>
            </>
          )}
        </div>
      </div>
      <div className="padded">
        {notice && (
          <div className="notice" role="status">
            {notice}
          </div>
        )}
        <p>
          {cfg
            ? `${cfg.terms.join(', ')} · up to ${cfg.maxPages} pages and ${cfg.maxLeads} admitted prospects per run · every ${cfg.intervalHours} hours · ${cfg.autoAdmit ? 'automatic phone-basis admission' : 'review before outreach'}`
            : 'Set your target industries and starting websites or search queries once. The worker discovers company-level contacts on a recurring schedule.'}
        </p>
        <p className="footnote">
          {demo
            ? 'Demo crawls included fictional HTML through the same extraction and admission logic. It never searches or fetches real websites.'
            : `Web search: ${ready ? 'API key configured; account access not yet proven' : 'BRAVE_SEARCH_API_KEY required'}. Crawling supplied starting URLs works without a search subscription.`}{' '}
          Public listings do not grant email or SMS permission. Source matches are qualification
          hints, not proof of a water-treatment requirement.
        </p>
        {!admin && <p className="footnote">An administrator configures and enables discovery.</p>}
      </div>
      {runs.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Recent discovery runs</caption>
            <thead>
              <tr>
                <th>Discovery run (SGT)</th>
                <th>Status</th>
                <th>Pages</th>
                <th>New prospects</th>
                <th>Admitted</th>
                <th>Search estimate</th>
              </tr>
            </thead>
            <tbody>
              {runs.slice(0, 4).map((r) => (
                <tr key={r.id}>
                  <td>
                    {sgt(r.created_at)}
                    {r.data.simulated && <small className="block">Simulated sources</small>}
                  </td>
                  <td>
                    <Chip tone={r.data.status.includes('issues') ? 'amber' : undefined}>
                      {r.data.status}
                    </Chip>
                  </td>
                  <td>{r.data.pages}</td>
                  <td>{r.data.found}</td>
                  <td>{r.data.admitted}</td>
                  <td>
                    USD {Number(r.data.searchReservedUsd || 0).toFixed(3)}
                    <small className="block">Estimate; billing unavailable</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(data.jobs || [])
        .filter(
          (j: Data) => j.kind.startsWith('discover-') && ['failed', 'ambiguous'].includes(j.state),
        )
        .slice(0, 3)
        .map((j: Data) => (
          <div className="notice" key={j.id}>
            <strong>Discovery issue:</strong> {j.error}
            <small className="block">
              {j.payload.url || j.payload.query || 'Scheduled cycle'}
            </small>{' '}
            {j.state === 'ambiguous' && (
              <>
                Review search acceptance before retrying paid work.{' '}
                <button
                  className="btn"
                  disabled={!admin || busy}
                  onClick={() => setReviewJob(j.id)}
                >
                  Record provider review
                </button>
              </>
            )}
          </div>
        ))}
      {prospects.length ? (
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Discovered businesses</caption>
            <thead>
              <tr>
                <th>Business and source</th>
                <th>Public business contact</th>
                <th>Fit evidence</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {prospects.slice(0, 30).map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.data.company || p.data.host}</strong>
                    <small className="block">
                      <a href={p.data.url} target="_blank" rel="noreferrer">
                        {p.data.host} <ExternalLink size={11} />
                      </a>
                      {p.data.simulated && ' · Fictional'}
                    </small>
                  </td>
                  <td>
                    {p.data.phone || 'No business phone found'}
                    <small className="block">{p.data.email || 'No role inbox found'}</small>
                  </td>
                  <td>
                    <details>
                      <summary>{p.data.matched?.join(', ') || 'Review required'}</summary>
                      <p>{p.data.reason}</p>
                      {(p.data.evidence || []).slice(-3).map((e: Data, i: number) => (
                        <div key={i}>
                          <small>
                            {sgt(e.observedAt)} ·{' '}
                            <a href={e.url} target="_blank" rel="noreferrer">
                              Source page
                            </a>
                          </small>
                          <p>{e.excerpt?.join(' … ')}</p>
                        </div>
                      ))}
                    </details>
                  </td>
                  <td>
                    <Chip tone={p.data.status === 'Needs review' ? 'amber' : undefined}>
                      {p.data.status}
                    </Chip>
                  </td>
                  <td>
                    <div className="inline wrap">
                      {p.contact_id ? (
                        <button className="btn" onClick={() => openLead(p.contact_id!)}>
                          Open lead
                        </button>
                      ) : p.data.status === 'Needs review' ? (
                        <>
                          <button
                            className="btn"
                            disabled={!admin || busy}
                            onClick={() => void run({ action: 'admitProspect', id: p.id })}
                          >
                            Admit to agent
                          </button>
                          <button
                            className="btn"
                            disabled={!writable || busy}
                            onClick={() => void run({ action: 'rejectProspect', id: p.id })}
                          >
                            Exclude
                          </button>
                        </>
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="No discovered prospects yet"
          text="Choose discovery rules, or try the fictional discovery demonstration. Suitable businesses will appear with source evidence."
        />
      )}
      {reviewJob && (
        <Modal title="Record discovery provider review" onClose={() => setReviewJob(null)}>
          <p>
            Check the search account request logs and billing first. This closes the uncertain local
            job and keeps its USD estimate. It does not repeat the search or claim a refund.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run({
                action: 'resolveDiscoveryJob',
                id: reviewJob,
                note: String(new FormData(e.currentTarget).get('note')),
              });
            }}
          >
            <Field label="Provider review note">
              <textarea name="note" minLength={10} maxLength={500} required rows={4} />
            </Field>
            <button type="submit" className="btn primary" disabled={busy}>
              Acknowledge without retry
            </button>
          </form>
        </Modal>
      )}
      {editing && (
        <Modal title="Prospect discovery rules" wide onClose={() => setEditing(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const lines = (key: string) =>
                String(f.get(key) || '')
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean);
              void run({
                action: 'saveDiscovery',
                data: {
                  enabled: f.has('enabled'),
                  queries: lines('queries'),
                  seeds: lines('seeds'),
                  directories: lines('directories'),
                  terms: String(f.get('terms'))
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                  excludedDomains: lines('excludedDomains'),
                  maxPages: Number(f.get('maxPages')),
                  maxLeads: Number(f.get('maxLeads')),
                  intervalHours: Number(f.get('intervalHours')),
                  autoAdmit: f.has('autoAdmit'),
                  basis: String(f.get('basis') || ''),
                  sourceReview: f.has('sourceReview'),
                  searchEstimateUsd: Number(f.get('searchEstimateUsd')),
                  searchBudgetUsd: Number(f.get('searchBudgetUsd')),
                },
              });
            }}
          >
            <div className="notice">
              {demo
                ? 'This environment only accepts included fictional source URLs. Use test/live mode for real discovery.'
                : 'Use publicly accessible business websites and directories whose access terms permit your intended use. The crawler follows robots rules and does not bypass login, CAPTCHA or blocks.'}
            </div>
            <Field
              label="Target industry keywords"
              hint="Comma-separated website terms. Matches are shown as evidence, not AI-certified fit."
            >
              <input
                name="terms"
                required
                defaultValue={
                  cfg?.terms.join(', ') ||
                  'food manufacturing, beverage, semiconductor, pharmaceutical'
                }
              />
            </Field>
            <Field
              label="Search queries"
              hint="One per line; maximum 3 per cycle. Requires a configured Brave Search account in test/live."
            >
              <textarea
                name="queries"
                rows={3}
                defaultValue={cfg?.queries.join('\n') || ''}
                placeholder="Singapore food manufacturers factory contact"
              />
            </Field>
            <Field
              label="Starting business websites"
              hint="One canonical public HTTPS URL per line; maximum 10. No search API needed."
            >
              <textarea
                name="seeds"
                rows={3}
                defaultValue={cfg?.seeds.join('\n') || ''}
                placeholder="https://business-website.sg/"
              />
            </Field>
            <Field
              label="Starting directory pages"
              hint="Maximum 5. Follow linked company websites; directory contact details are never admitted."
            >
              <textarea
                name="directories"
                rows={2}
                defaultValue={cfg?.directories?.join('\n') || ''}
              />
            </Field>
            <Field label="Excluded domains" hint="One domain per line. Applies to subdomains too.">
              <textarea
                name="excludedDomains"
                rows={2}
                defaultValue={cfg?.excludedDomains.join('\n') || ''}
              />
            </Field>
            <div className="form-grid">
              <Field label="Maximum pages per run">
                <input
                  name="maxPages"
                  type="number"
                  min={1}
                  max={50}
                  required
                  defaultValue={cfg?.maxPages || 20}
                />
              </Field>
              <Field label="Maximum automatic admissions per run">
                <input
                  name="maxLeads"
                  type="number"
                  min={1}
                  max={20}
                  required
                  defaultValue={cfg?.maxLeads || 5}
                />
              </Field>
              <Field label="Repeat every (hours)">
                <input
                  name="intervalHours"
                  type="number"
                  min={24}
                  max={720}
                  required
                  defaultValue={cfg?.intervalHours || 24}
                />
              </Field>
              <Field
                label="Estimated USD per search request"
                hint="Enter your account rate. This is an estimate, not provider billing."
              >
                <input
                  name="searchEstimateUsd"
                  type="number"
                  min={0}
                  max={5}
                  step="0.001"
                  required
                  defaultValue={cfg?.searchEstimateUsd ?? 0.01}
                />
              </Field>
              <Field label="Search budget per run (USD)">
                <input
                  name="searchBudgetUsd"
                  type="number"
                  min={0.001}
                  max={20}
                  step="0.001"
                  required
                  defaultValue={cfg?.searchBudgetUsd || 1}
                />
              </Field>
            </div>
            <label className="check-label">
              <input name="autoAdmit" type="checkbox" defaultChecked={cfg?.autoAdmit || false} />
              Automatically admit qualifying company phone contacts to the agent
            </label>
            <Field
              label="Reviewed business phone contact basis"
              hint="Required for automatic or manual admission. This records your review; finding a public number does not itself prove permission. Email/SMS remain disabled until requested."
            >
              <textarea name="basis" rows={3} maxLength={500} defaultValue={cfg?.basis || ''} />
            </Field>
            <p className="footnote">
              Automatic admission adds “Web discovery” as a cold source to your existing agent
              objective. Calls still require agent enablement, provider activation, budgets, calling
              hours, suppression checks and the test allowlist.
            </p>
            <label className="check-label">
              <input
                type="checkbox"
                name="sourceReview"
                defaultChecked={cfg?.sourceReview || false}
              />
              I have reviewed source access and the intended business contact use
            </label>
            <label className="check-label">
              <input type="checkbox" name="enabled" defaultChecked={cfg?.enabled || false} />
              Enable recurring discovery
            </label>
            <div className="form-actions">
              <button className="btn primary" disabled={busy} type="submit">
                Save discovery rules
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
