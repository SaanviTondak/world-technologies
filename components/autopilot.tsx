'use client';
import Discovery from './discovery';
import { useState } from 'react';
import { Bot, Play, Pause, Upload, Settings2, ArrowRight, ShieldCheck } from 'lucide-react';
import { type Data, type Entity } from '@/lib/types';
import { Chip, Empty, Field, Modal, Stat } from './ui';
import { sgt } from '@/lib/scheduling';
export default function Autopilot({
  data,
  act,
  openLead,
}: {
  data: Data;
  act: (input: Data, close?: boolean) => Promise<any>;
  openLead: (id: string) => void;
}) {
  const rows = (key: string): Entity[] => data[key] || [];
  const s = rows('settings')[0]?.data || {};
  const cfg = s.autopilot;
  const demo = data.mode === 'demo';
  const admin = data.context.role === 'admin';
  const writable = data.context.role !== 'viewer';
  const [dialog, setDialog] = useState<'policy' | 'batch' | null>(null),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState(''),
    [csv, setCsv] = useState('');
  const cases = rows('agent_cases'),
    decisions = rows('agent_decisions');
  const lead = (id: string) => rows('contacts').find((l) => l.id === id);
  async function run(input: Data) {
    setBusy(true);
    const result = await act(input, false);
    setBusy(false);
    if (result) {
      setDialog(null);
      setFeedback(
        input.action === 'demoAutopilot'
          ? 'Agent demonstration admitted. Watch the worker create queues, call, send requested information and escalate engineering work.'
          : 'Saved. The agent will evaluate eligible contacts automatically.',
      );
    }
    return result;
  }
  return (
    <>
      <div className="agent-hero">
        <div className="agent-hero-icon">
          <Bot size={34} />
        </div>
        <div>
          <div className="eyebrow">AUTONOMOUS SALES OPERATIONS</div>
          <h2>
            Give the agent an objective.
            <br />
            Step in when your expertise is needed.
          </h2>
          <p>
            The agent creates outreach queues, qualifies requirements and manages permitted next
            actions. Your team handles engineering, commercial decisions and exceptions.
          </p>
        </div>
        <Chip tone={cfg?.enabled ? 'green' : 'amber'}>
          {cfg?.enabled ? 'Agent enabled' : 'Awaiting objective'}
        </Chip>
      </div>
      <div className="agent-controls">
        <div>
          <strong>
            {cfg?.objective || 'Set one standing objective for your approved sources.'}
          </strong>
          <p>
            {cfg
              ? `Policy v${cfg.version} · ${cfg.maxAttempts} attempts / contact · ${cfg.maxMessages} automatic messages · ${cfg.autoBook ? 'calendar booking enabled' : 'calendar requests only'}`
              : 'No automatic outreach starts until an admin enables a policy.'}
          </p>
        </div>
        <div className="inline wrap">
          <button className="btn" disabled={!admin || busy} onClick={() => setDialog('policy')}>
            <Settings2 size={15} />
            Set objective & rules
          </button>
          {cfg && (
            <button
              className="btn"
              disabled={!admin || busy}
              onClick={() => {
                const { version: _version, ...input } = cfg;
                void _version;
                void run({ action: 'saveAutopilot', data: { ...input, enabled: !cfg.enabled } });
              }}
            >
              {cfg.enabled ? <Pause size={15} /> : <Play size={15} />}{' '}
              {cfg.enabled ? 'Pause agent' : 'Resume agent'}
            </button>
          )}
        </div>
      </div>
      {feedback && (
        <div className="notice" role="status">
          {feedback}
        </div>
      )}
      {demo && (
        <div className="notice">
          <ShieldCheck size={17} />
          <span>
            This environment simulates provider conversations and deliveries. Agent decisions,
            source admission, queues and handoffs persist in PostgreSQL. No external contact occurs.
          </span>
        </div>
      )}
      <div className="stats-grid">
        <Stat
          label="Agent-owned contacts"
          value={cases.filter((c) => c.data.owner === 'agent').length}
          detail="No manual campaign creation needed"
          icon={<Bot size={18} />}
        />
        <Stat
          label="Waiting or working"
          value={cases.filter((c) => ['Waiting', 'Working'].includes(c.data.state)).length}
          detail="Queued calls, follow-ups and responses"
          icon={<Play size={18} />}
        />
        <Stat
          label="Needs human expertise"
          value={cases.filter((c) => c.data.state === 'Needs human').length}
          detail="Engineering and ambiguous requests"
          icon={<ShieldCheck size={18} />}
        />
        <Stat
          label="Blocked by setup / rules"
          value={cases.filter((c) => c.data.state === 'Blocked').length}
          detail="Permission, provider or budget issue"
          icon={<Settings2 size={18} />}
        />
      </div>
      <Discovery data={data} act={act} openLead={openLead} />
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Feed the agent once; let it run the workflow</h2>
            <p>
              Approved batch → automatic lead records → cold/enquiry routing → calls → permitted
              follow-ups → exceptions only
            </p>
          </div>
          <div className="inline wrap">
            {demo && (
              <button
                className="btn primary"
                disabled={!admin || busy}
                onClick={() => void run({ action: 'demoAutopilot' })}
              >
                <Play size={15} />
                {busy ? 'Starting…' : 'Run agent demonstration'}
              </button>
            )}
            <button
              className="btn"
              disabled={!writable || !cfg?.enabled || busy}
              onClick={() => {
                setCsv('');
                setDialog('batch');
              }}
            >
              <Upload size={15} />
              Admit lead batch
            </button>
          </div>
        </div>
        <div className="padded">
          <p className="footnote">
            First-party enquiries can create records automatically through the secured intake
            integration: <strong>connect your website backend once</strong> from your server.
            Configure a source-scoped token and permission evidence. CSV is a batch input, rather
            than a list of records to create manually. Discovery above can supply new prospects
            automatically.
          </p>
        </div>
      </section>
      <div className="two-columns">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Your attention is needed</h2>
              <p>Work the agent cannot complete under the approved rules</p>
            </div>
          </div>
          {cases
            .filter((c) => ['Needs human', 'Blocked'].includes(c.data.state))
            .map((c) => (
              <div className="agent-case" key={c.id}>
                <div className="inline spread">
                  <button className="text-link" onClick={() => openLead(c.contact_id!)}>
                    {lead(c.contact_id!)?.data.company || 'Contact'}
                  </button>
                  <Chip
                    tone={
                      c.data.state === 'Needs human'
                        ? 'amber'
                        : c.data.state === 'Blocked'
                          ? 'red'
                          : undefined
                    }
                  >
                    {c.data.state}
                  </Chip>
                </div>
                <h3>{c.data.reason}</h3>
                <p>{c.data.nextAction}</p>
                <div className="inline wrap">
                  <button
                    className="btn"
                    disabled={!writable || busy}
                    onClick={() => openLead(c.contact_id!)}
                  >
                    Open full brief <ArrowRight size={13} />
                  </button>
                  {c.data.owner === 'agent' ? (
                    <button
                      className="btn"
                      disabled={!writable || busy}
                      onClick={() =>
                        void run({ action: 'agentOwnership', id: c.contact_id, owner: 'human' })
                      }
                    >
                      Take over
                    </button>
                  ) : (
                    <button
                      className="btn"
                      disabled={!writable || busy}
                      onClick={() =>
                        void run({ action: 'agentOwnership', id: c.contact_id, owner: 'agent' })
                      }
                    >
                      Return to agent
                    </button>
                  )}
                </div>
              </div>
            ))}
          {!cases.some((c) => ['Needs human', 'Blocked'].includes(c.data.state)) && (
            <Empty
              title="No handoffs waiting"
              text="The agent brings engineering decisions, unclear requests and operational blockers here."
            />
          )}
        </section>
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Agent activity & reasons</h2>
              <p>Persisted decisions; no invented thought process</p>
            </div>
          </div>
          {decisions.slice(0, 20).map((d) => (
            <div className="agent-decision" key={d.id}>
              <small>
                {sgt(d.created_at)} · {lead(d.contact_id!)?.data.company}
              </small>
              <strong>{d.data.action}</strong>
              <p>{d.data.reason}</p>
              <Chip tone={d.data.state === 'Needs human' ? 'amber' : undefined}>
                {d.data.state}
              </Chip>
            </div>
          ))}
          {!decisions.length && (
            <Empty
              title="Ready for your objective"
              text="Run the demonstration or connect an approved input source to see automatic decisions."
            />
          )}
        </section>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Agent-owned work</h2>
            <p>Campaigns and CRM records remain available as an audit trail and manual override.</p>
          </div>
        </div>
        {cases.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Contact</th>
                  <th>Owner</th>
                  <th>State</th>
                  <th>Next action</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <button className="text-link" onClick={() => openLead(c.contact_id!)}>
                        {lead(c.contact_id!)?.data.company || 'Contact'}
                      </button>
                    </td>
                    <td>{c.data.owner}</td>
                    <td>
                      <Chip
                        tone={
                          c.data.state === 'Needs human'
                            ? 'amber'
                            : c.data.state === 'Blocked'
                              ? 'red'
                              : undefined
                        }
                      >
                        {c.data.state}
                      </Chip>
                    </td>
                    <td>{c.data.nextAction}</td>
                    <td className="job-reason">{c.data.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="No admitted contacts"
            text="Enquiries and reviewed batches will enter here automatically."
          />
        )}
      </section>
      {dialog === 'policy' && (
        <Modal title="Standing agent objective & limits" onClose={() => setDialog(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void run({
                action: 'saveAutopilot',
                data: {
                  enabled: form.has('enabled'),
                  objective: form.get('objective'),
                  sources: String(form.get('sources'))
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  enquirySources: String(form.get('enquirySources'))
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  agentVersionId: form.get('agentVersionId'),
                  campaignBudgetUsd: Number(form.get('budget')),
                  maxAttempts: Number(form.get('maxAttempts')),
                  retryHours: Number(form.get('retryHours')),
                  maxMessages: Number(form.get('maxMessages')),
                  autoBook: form.has('autoBook'),
                  templateIds: form.getAll('templateIds'),
                },
              });
            }}
          >
            <Field label="Agent objective">
              <textarea
                name="objective"
                rows={3}
                required
                defaultValue={
                  cfg?.objective ||
                  'Qualify industrial water requirements, send requested approved information and schedule follow-up. Escalate engineering, quotations and uncertain requests.'
                }
              />
            </Field>
            <Field label="Approved source names · comma separated">
              <input
                name="sources"
                required
                defaultValue={
                  cfg?.sources.join(', ') || 'Website enquiries, Reviewed business list'
                }
              />
            </Field>
            <Field label="Enquiry sources · all other approved sources use cold instructions">
              <input
                name="enquirySources"
                defaultValue={cfg?.enquirySources.join(', ') || 'Website enquiries'}
              />
            </Field>
            <Field label="Reviewed agent version">
              <select name="agentVersionId" defaultValue={cfg?.agentVersionId}>
                {rows('agent_versions').map((a) => (
                  <option key={a.id} value={a.id}>
                    Version {a.data.version} · {a.data.llmModel}
                  </option>
                ))}
              </select>
            </Field>
            <div className="form-grid">
              {[
                ['budget', 'Managed queue cap · USD', cfg?.campaignBudgetUsd || 30],
                ['maxAttempts', 'Maximum call attempts', cfg?.maxAttempts || 2],
                ['retryHours', 'Retry spacing · hours', cfg?.retryHours || 48],
                ['maxMessages', 'Automatic message limit', cfg?.maxMessages || 3],
              ].map(([name, label, value]) => (
                <Field key={name} label={String(label)}>
                  <input type="number" name={String(name)} defaultValue={value} required />
                </Field>
              ))}
            </div>
            <p>Approved fixed follow-up responses:</p>
            {rows('templates')
              .filter((t) => t.data.approved)
              .map((t) => (
                <label className="check-label" key={t.id}>
                  <input
                    type="checkbox"
                    name="templateIds"
                    value={t.id}
                    defaultChecked={cfg?.templateIds.includes(t.id)}
                  />
                  {t.data.name} · {t.data.channel}
                </label>
              ))}
            <label className="check-label">
              <input name="autoBook" type="checkbox" defaultChecked={cfg?.autoBook} />
              Allow calendar booking after the customer requests a slot
            </label>
            <label className="check-label">
              <input name="enabled" type="checkbox" defaultChecked={cfg?.enabled} />
              Enable agent-managed outreach for these sources
            </label>
            <div className="notice">
              Existing suppression, reviewed contact basis, channel permission, provider readiness,
              calling windows and global budgets remain mandatory. Test/live mode also needs
              separate authenticated outreach activation.
            </div>
            <button className="btn primary" disabled={busy}>
              Save standing rules
            </button>
          </form>
        </Modal>
      )}
      {dialog === 'batch' && (
        <Modal title="Admit a reviewed source batch" onClose={() => setDialog(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run({
                action: 'admitBatch',
                data: {
                  csv,
                  source: f.get('source'),
                  basis: f.get('basis'),
                  reviewed: f.has('reviewed'),
                },
              });
            }}
          >
            <Field label="Approved source">
              <select name="source">
                {cfg.sources.map((s: string) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="CSV file">
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > 1_000_000) {
                    setFeedback('CSV exceeds 1 MB');
                    return;
                  }
                  setCsv(await file.text());
                }}
              />
            </Field>
            <Field label="Batch CSV">
              <textarea
                rows={5}
                value={csv}
                onChange={(e) => setCsv(e.target.value)}
                required
                placeholder="company,name,email,phone,service"
              />
            </Field>
            <Field label="Reviewed voice-contact basis and source evidence">
              <textarea name="basis" rows={2} required minLength={10} />
            </Field>
            <label className="check-label">
              <input type="checkbox" name="reviewed" required />I reviewed the voice-contact basis
              for this batch
            </label>
            <p className="footnote">
              This single batch admission authorises voice consideration. Email/SMS permission is
              captured separately from real requests; CSV permission columns are ignored. Records
              and outreach queues are created automatically.
            </p>
            <button className="btn primary" disabled={busy}>
              Admit batch to agent
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
