'use client';
import Link from 'next/link';
import Autopilot from './autopilot';
import { useRouter } from 'next/navigation';
import { useState, useEffect, useMemo, type FormEvent } from 'react';
import {
  Mic,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Droplets,
  FileText,
  LayoutDashboard,
  ListTodo,
  Mail,
  Menu,
  MessageSquare,
  Pause,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Target,
  Upload,
  Users,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { Chip, Empty, Modal, Field, Stat } from './ui';
import { type Entity, type Data } from '@/lib/types';
import { sgt } from '@/lib/scheduling';
const views = [
  { id: 'autopilot', label: 'Agent desk', icon: Sparkles },
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'campaigns', label: 'Campaigns', icon: Target },
  { id: 'inbox', label: 'Follow-ups & inbox', icon: Mail },
  { id: 'meetings', label: 'Meetings & tasks', icon: CalendarDays },
  { id: 'agent', label: 'Agent & knowledge', icon: Sparkles },
  { id: 'settings', label: 'Settings', icon: Settings2 },
];
const titles: Record<string, string[]> = {
  autopilot: [
    'The agent owns the next step.',
    'Set direction once. Follow progress and handle exceptions.',
  ],
  overview: ['A clearer view of every conversation.', 'Your sales workspace, connected.'],
  leads: [
    'Build the right conversations.',
    'Manage contacts, requirements and permission to reach out.',
  ],
  calls: ['Every conversation, in context.', 'Review outcomes, evidence and the next best action.'],
  campaigns: [
    'Thoughtful outreach. Clear controls.',
    'Review eligibility before starting a campaign.',
  ],
  inbox: [
    'Keep the conversation moving.',
    'Review follow-ups and bring customer replies into one place.',
  ],
  meetings: [
    'Turn interest into the next step.',
    'Coordinate your team’s callbacks and meeting requests.',
  ],
  agent: [
    'Your expertise. A consistent voice.',
    'Manage approved knowledge and versioned conversation settings.',
  ],
  settings: [
    'A workspace you control.',
    'Team access, provider readiness, budgets and outreach controls.',
  ],
};
const fmtUsd = (v: number) => `USD $${v.toFixed(2)}`;
const when = (value: string) => (value ? sgt(value) : 'Not recorded');
const leadFields = [
  ['company', 'Company'],
  ['name', 'Contact name'],
  ['email', 'Email'],
  ['phone', 'Phone · E.164 or Singapore'],
  ['industry', 'Industry'],
  ['service', 'Service interest'],
  ['location', 'Location'],
  ['owner', 'Owner'],
  ['source', 'Source'],
  ['tags', 'Tags · comma separated'],
  ['equipment', 'Existing equipment'],
  ['painPoints', 'Pain points / stated enquiry'],
  ['timeline', 'Timeline'],
  ['budget', 'Budget · if disclosed'],
  ['role', 'Decision role · if disclosed'],
  ['basis', 'Reviewed contact basis / permission source'],
];
export default function Workspace() {
  const router = useRouter();
  const [now, setNow] = useState(0);
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [view, setView] = useState('autopilot'),
    [toast, setToast] = useState(''),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState('All'),
    [page, setPage] = useState(1),
    [mobile, setMobile] = useState(false);
  const [modal, setModal] = useState<Data | null>(null),
    [selected, setSelected] = useState<string[]>([]),
    [csv, setCsv] = useState(''),
    [mapping, setMapping] = useState<Record<string, string>>({}),
    [preview, setPreview] = useState<Data[] | null>(null),
    [dateRange, setDateRange] = useState('30'),
    [campaignFilter, setCampaignFilter] = useState('all');
  const rows = (key: string): Entity[] => data?.[key] || [];
  const lead = (id: string) => rows('contacts').find((x) => x.id === id);
  async function load(initial = false) {
    try {
      const r = await fetch('/api/workspace', { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setData(d);
      setNow(Date.now());
      setError('');
    } catch (e) {
      if (initial || !data) setError(e instanceof Error ? e.message : 'Unable to load workspace');
    }
  }
  useEffect(() => {
    const v = new URLSearchParams(location.search).get('view');
    if (v && views.some((x) => x.id === v)) setView(v);
    void load(true);
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    setSearch('');
    setFilter('All');
    setPage(1);
    setSelected([]);
  }, [view]);
  async function act(input: Data, close = true) {
    setBusy(true);
    try {
      const r = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error);
      await load();
      if (close) setModal(null);
      setToast('Saved to workspace');
      return result;
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Action failed');
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function exportLeads() {
    const r = await fetch('/api/workspace?export=leads');
    if (!r.ok) {
      setToast('Export failed: authentication or access required');
      return;
    }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'leads.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  function nav(id: string) {
    setView(id);
    setMobile(false);
    history.replaceState({}, '', `/?view=${id}`);
  }
  const s = rows('settings')[0]?.data || {};
  const demo = data?.mode === 'demo';
  const writable = data?.context?.role !== 'viewer';
  const admin = data?.context?.role === 'admin';
  const calls = rows('calls').filter(
    (x) =>
      (campaignFilter === 'all' || x.data.campaignId === campaignFilter) &&
      now - new Date(x.created_at).getTime() <= Number(dateRange) * 86400000,
  );
  const connected = calls.filter((x) => x.data.providerConnected === true).length,
    human = calls.filter((x) => x.data.humanContact === true).length,
    qualified = calls.filter(
      (x) => x.data.outcome === 'qualified' && x.data.humanContact === true,
    ).length;
  const due = rows('tasks').filter(
    (x) => x.data.status === 'Open' && new Date(x.data.dueAt) <= new Date(),
  );
  const spend = calls.reduce((n, x) => n + Number(x.data.providerCostUsd ?? 0), 0),
    estimated = calls.reduce((n, x) => n + Number(x.data.estimatedCostUsd ?? 0), 0);
  const activeLead = modal?.leadId ? lead(modal.leadId) : null;
  function contactName(id: string) {
    return lead(id)?.data.name || 'Unknown contact';
  }
  function companyName(id: string) {
    return lead(id)?.data.company || 'Contact unavailable';
  }
  function btn(
    text: string,
    onClick: () => void,
    primary = false,
    icon?: React.ReactNode,
    disabled = false,
  ) {
    return (
      <button
        className={`btn ${primary ? 'primary' : ''}`}
        onClick={onClick}
        disabled={busy || disabled}
      >
        {icon}
        {text}
      </button>
    );
  }
  function openLead(id: string) {
    setModal({ type: 'lead', leadId: id });
  }
  function formSubmit(e: FormEvent<HTMLFormElement>, fn: (d: Data) => void) {
    e.preventDefault();
    const d: Data = Object.fromEntries(new FormData(e.currentTarget));
    fn(d);
  }
  function leadsTable(records: Entity[], selectable = false) {
    const filtered = records.filter(
      (x) =>
        `${x.data.name} ${x.data.company} ${x.data.email} ${x.data.phone} ${x.data.tags}`
          .toLowerCase()
          .includes(search.toLowerCase()) &&
        (filter === 'All' || x.data.stage === filter),
    );
    const pages = Math.max(1, Math.ceil(filtered.length / 10));
    return (
      <>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {selectable && (
                  <th>
                    <input
                      aria-label="Select visible leads"
                      type="checkbox"
                      checked={
                        filtered
                          .slice((page - 1) * 10, page * 10)
                          .every((x) => selected.includes(x.id)) && filtered.length > 0
                      }
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [
                                ...new Set([
                                  ...selected,
                                  ...filtered.slice((page - 1) * 10, page * 10).map((x) => x.id),
                                ]),
                              ]
                            : selected.filter(
                                (id) =>
                                  !filtered
                                    .slice((page - 1) * 10, page * 10)
                                    .some((x) => x.id === id),
                              ),
                        )
                      }
                    />
                  </th>
                )}
                <th>Company / contact</th>
                <th>Service interest</th>
                <th>Stage</th>
                <th>Contact basis</th>
                <th>Owner</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filtered.slice((page - 1) * 10, page * 10).map((x) => (
                <tr key={x.id}>
                  {selectable && (
                    <td>
                      <input
                        aria-label={`Select ${x.data.company}`}
                        type="checkbox"
                        checked={selected.includes(x.id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, x.id]
                              : selected.filter((id) => id !== x.id),
                          )
                        }
                      />
                    </td>
                  )}
                  <td>
                    <button className="cell-link" onClick={() => openLead(x.id)}>
                      {x.data.company}
                      <span>
                        {x.data.name}{' '}
                        <span className="subtle">· {x.data.location || 'Singapore'}</span>
                      </span>
                    </button>
                  </td>
                  <td>{x.data.service || 'Unspecified'}</td>
                  <td>
                    <Chip>{x.data.stage}</Chip>
                  </td>
                  <td>
                    <span
                      className={
                        x.data.suppressed
                          ? 'text-red'
                          : x.data.voicePermission && x.data.basis
                            ? 'text-green'
                            : 'text-amber'
                      }
                    >
                      {x.data.suppressed
                        ? 'Do not contact'
                        : x.data.voicePermission && x.data.basis
                          ? 'Reviewed'
                          : 'Needs review'}
                    </span>
                  </td>
                  <td>
                    <span className="avatar small">{(x.data.owner || 'U')[0]}</span>{' '}
                    {x.data.owner || 'Unassigned'}
                  </td>
                  <td>
                    <button
                      className="icon-btn"
                      aria-label={`View ${x.data.company}`}
                      onClick={() => openLead(x.id)}
                    >
                      <ChevronRight size={17} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!filtered.length && (
          <Empty title="No leads match" text="Adjust your filters or import your first leads." />
        )}
        <div className="table-foot">
          <span>
            {filtered.length
              ? `${(page - 1) * 10 + 1}–${Math.min(page * 10, filtered.length)} of ${filtered.length} leads`
              : '0 leads'}
          </span>
          <div>
            {btn(
              'Previous',
              () => setPage(Math.max(1, page - 1)),
              false,
              <ChevronLeft size={14} />,
              page === 1,
            )}
            <span className="page-label">
              {page} / {pages}
            </span>
            {btn(
              'Next',
              () => setPage(Math.min(pages, page + 1)),
              false,
              <ChevronRight size={14} />,
              page >= pages,
            )}
          </div>
        </div>
      </>
    );
  }
  function callTable(records: Entity[], compact = false) {
    return records.length ? (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Contact</th>
              <th>Outcome</th>
              <th>Duration</th>
              {!compact && (
                <>
                  <th>Connection evidence</th>
                  <th>Cost · USD</th>
                </>
              )}
              <th>When · SGT</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {records.map((c) => (
              <tr key={c.id}>
                <td>
                  <button
                    className="cell-link"
                    onClick={() => setModal({ type: 'call', id: c.id })}
                  >
                    {companyName(c.contact_id!)}
                    <span>{contactName(c.contact_id!)}</span>
                  </button>
                </td>
                <td>
                  <Chip>{c.data.outcome || c.data.status}</Chip>
                  {c.data.simulated && <small className="block subtle">Simulated</small>}
                </td>
                <td>
                  {c.data.durationSeconds
                    ? `${Math.floor(c.data.durationSeconds / 60)}m ${Math.round(c.data.durationSeconds % 60)}s`
                    : '—'}
                </td>
                {!compact && (
                  <>
                    <td>
                      {c.data.humanContact === true
                        ? 'Human contact'
                        : c.data.outcome === 'voicemail'
                          ? 'Voicemail'
                          : c.data.providerConnected
                            ? 'Provider connected · human unknown'
                            : 'Unknown'}
                    </td>
                    <td>
                      {c.data.providerCostUsd != null ? (
                        fmtUsd(c.data.providerCostUsd)
                      ) : (
                        <span className="subtle">Est. {fmtUsd(c.data.estimatedCostUsd || 0)}</span>
                      )}
                    </td>
                  </>
                )}
                <td>{when(c.created_at)}</td>
                <td>
                  <button
                    className="icon-btn"
                    aria-label="View call"
                    onClick={() => setModal({ type: 'call', id: c.id })}
                  >
                    <ArrowUpRight size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <Empty
        title="No calls in this view"
        text="Eligible calls will appear after the worker processes a running campaign."
      />
    );
  }
  const chart = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - 6 + i);
        const end = new Date(start.getTime() + 86400000);
        const all = (data?.calls || []).filter(
          (x: Entity) =>
            new Date(x.created_at) >= start &&
            new Date(x.created_at) < end &&
            (campaignFilter === 'all' || x.data.campaignId === campaignFilter),
        );
        return {
          label: new Intl.DateTimeFormat('en-SG', {
            weekday: 'short',
            timeZone: 'Asia/Singapore',
          }).format(start),
          attempts: all.length,
          human: all.filter((x: Entity) => x.data.humanContact === true).length,
        };
      }),
    [data, campaignFilter],
  );
  if (!data)
    return (
      <main className="loading-screen">
        {error ? (
          <>
            <h1>Let’s connect your workspace</h1>
            <p role="alert">{error}</p>
            <p>
              Start PostgreSQL, run <code>npm run setup</code>, then refresh. Test/live users must
              sign in.
            </p>
            <div>
              {btn('Retry', () => void load(true), true)}{' '}
              <a className="btn" href="/login">
                Sign in
              </a>
            </div>
          </>
        ) : (
          <>
            <span className="spinner" />
            Loading your workspace…
          </>
        )}
      </main>
    );
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobile ? 'open' : ''}`}>
        <Link className="brand" href="/">
          <div className="brand-mark">
            W<span>≈</span>
          </div>
          <div>
            WORLD<span>TECHNOLOGIES</span>
          </div>
        </Link>
        <div className="workspace-label">
          SALES WORKSPACE <span>AI</span>
        </div>
        <nav aria-label="Main navigation">
          {views.map((v) => (
            <button
              key={v.id}
              aria-label={v.label}
              onClick={() => nav(v.id)}
              className={view === v.id ? 'active' : ''}
            >
              <v.icon size={18} />
              {v.label}
              {v.id === 'inbox' && (
                <span className="nav-count">
                  {rows('messages').filter((x) => x.data.status === 'draft').length}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="agent-status">
            <span className="pulse" />
            <div>
              {demo ? 'Demo environment' : 'Provider environment'}
              <small>
                {demo
                  ? 'Fictional data · no external actions'
                  : data.mode === 'test'
                    ? 'Restricted allowlist testing'
                    : 'Live · operator controls apply'}
              </small>
            </div>
          </div>
          <button className="profile" onClick={() => nav('settings')}>
            <span className="avatar">{demo ? 'DO' : 'WT'}</span>
            <span>
              {demo ? 'Demo operator' : 'Team member'}
              <small>{data.context.role} · Singapore</small>
            </span>
            <Settings2 size={16} />
          </button>
        </div>
      </aside>
      {mobile && (
        <button
          className="mobile-shade"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-btn mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={21} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={13} />
            <strong>{views.find((v) => v.id === view)?.label}</strong>
          </div>
          <div className="topbar-right">
            <span className="timezone">
              <Clock3 size={14} /> Asia/Singapore
            </span>
            <Chip tone={demo ? 'amber' : 'green'}>
              {demo ? 'Demo mode' : data.mode === 'test' ? 'Restricted test' : 'Live mode'}
            </Chip>
            <button className="icon-btn" aria-label="Refresh workspace" onClick={() => void load()}>
              <RefreshCw size={17} />
            </button>
            <span className="avatar small">WT</span>
          </div>
        </header>
        <main className="main-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                WORLD TECHNOLOGIES / {views.find((v) => v.id === view)?.label.toUpperCase()}
              </div>
              <h1>
                {view === 'overview' ? 'Sales overview' : views.find((v) => v.id === view)?.label}
              </h1>
              <p>{titles[view]?.[view === 'overview' ? 0 : 1]}</p>
            </div>
            <div className="heading-actions">
              {view === 'overview' &&
                btn('View campaigns', () => nav('campaigns'), false, <Target size={16} />)}
              {view === 'leads' && (
                <>
                  {btn('Export', () => exportLeads(), false, <ArrowDownToLine size={16} />)}
                  {btn(
                    'Import CSV',
                    () => {
                      setCsv('');
                      setPreview(null);
                      setMapping({});
                      setModal({ type: 'import' });
                    },
                    false,
                    <Upload size={16} />,
                    !writable,
                  )}
                  {btn(
                    'Add lead',
                    () => setModal({ type: 'leadForm' }),
                    true,
                    <Plus size={16} />,
                    !writable,
                  )}
                </>
              )}
              {view === 'campaigns' &&
                btn(
                  'New campaign',
                  () => setModal({ type: 'campaignForm' }),
                  true,
                  <Plus size={16} />,
                  !writable,
                )}
              {view === 'inbox' &&
                btn(
                  'Compose follow-up',
                  () => setModal({ type: 'compose' }),
                  true,
                  <Plus size={16} />,
                  !writable,
                )}
              {view === 'meetings' &&
                btn(
                  'Create task',
                  () => setModal({ type: 'task' }),
                  true,
                  <Plus size={16} />,
                  !writable,
                )}
            </div>
          </div>
          {error && <div className="notice danger">Workspace data may be stale: {error}</div>}
          {s.stopOutreach && (
            <div className="notice danger">
              <Square size={16} />
              <strong>New outreach is stopped.</strong> Existing calls continue. Change this in
              Settings.
            </div>
          )}
          {!writable && (
            <div className="notice">
              <ShieldCheck size={16} />
              Viewer access · records and exports are available. Ask an admin for permission to make
              changes.
            </div>
          )}
          {view === 'autopilot' && <Autopilot data={data} act={act} openLead={openLead} />}
          {view === 'overview' && (
            <>
              <div className="filter-bar">
                <div className="section-kicker">
                  <span className="pulse" /> Workspace performance
                </div>
                <div className="inline">
                  <select
                    aria-label="Campaign filter"
                    value={campaignFilter}
                    onChange={(e) => setCampaignFilter(e.target.value)}
                  >
                    <option value="all">All campaigns</option>
                    {rows('campaigns').map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.data.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Date range"
                    value={dateRange}
                    onChange={(e) => setDateRange(e.target.value)}
                  >
                    <option value="7">Last 7 days</option>
                    <option value="30">Last 30 days</option>
                    <option value="90">Last 90 days</option>
                  </select>
                </div>
              </div>
              <div className="stats-grid">
                <Stat
                  label="Calls attempted"
                  value={calls.length}
                  detail={`${connected} provider connected · ${human} human contacts`}
                  icon={<Phone size={18} />}
                />
                <Stat
                  label="Qualified conversations"
                  value={qualified}
                  detail={`${human ? Math.round((qualified / human) * 100) : 0}% of ${human} human contacts`}
                  icon={<Target size={18} />}
                />
                <Stat
                  label="Meeting requests"
                  value={rows('meetings').filter((x) => x.data.status !== 'Confirmed').length}
                  detail={`${rows('meetings').filter((x) => x.data.status === 'Confirmed').length} confirmed on external calendar`}
                  icon={<CalendarDays size={18} />}
                />
                <Stat
                  label="Provider-reported spend"
                  value={calls.some((x) => x.data.providerCostUsd != null) ? fmtUsd(spend) : '—'}
                  detail={`${fmtUsd(estimated)} call estimates · ${demo ? 'simulated' : 'billing may arrive later'}`}
                  icon={<Wallet size={18} />}
                />
              </div>
              <div className="overview-grid">
                <section className="panel chart-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Conversation activity</h2>
                      <p>Attempts and human contacts over the last 7 days</p>
                    </div>
                    <div className="legend">
                      <span>
                        <i />
                        Attempts
                      </span>
                      <span>
                        <i />
                        Human contacts
                      </span>
                    </div>
                  </div>
                  <div className="chart">
                    <div className="chart-y">
                      {[4, 3, 2, 1, 0].map((n) => (
                        <span key={n}>
                          {Math.ceil((Math.max(4, ...chart.map((x) => x.attempts)) / 4) * n)}
                        </span>
                      ))}
                    </div>
                    <div className="chart-bars">
                      {chart.map((d, i) => (
                        <div className="chart-day" key={i}>
                          <div className="bar-track">
                            <div
                              className="bar attempts"
                              title={`${d.attempts} attempts`}
                              style={{
                                height: `${(d.attempts / Math.max(4, ...chart.map((x) => x.attempts))) * 100}%`,
                              }}
                            />
                            <div
                              className="bar humans"
                              title={`${d.human} human contacts`}
                              style={{
                                height: `${(d.human / Math.max(4, ...chart.map((x) => x.attempts))) * 100}%`,
                              }}
                            />
                          </div>
                          <span>{d.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="chart-note">
                    <ShieldCheck size={14} />
                    Unknown human-contact outcomes are excluded from conversion rates.
                  </div>
                </section>
                <section className="panel next-actions">
                  <div className="panel-heading">
                    <div>
                      <h2>Your next steps</h2>
                      <p>A little attention goes a long way.</p>
                    </div>
                    <span className="count-pill">{due.length} due</span>
                  </div>
                  {rows('tasks')
                    .filter((x) => x.data.status === 'Open')
                    .slice(0, 3)
                    .map((t) => (
                      <button
                        key={t.id}
                        className="next-task"
                        onClick={() => openLead(t.contact_id!)}
                      >
                        <span className="task-dot">
                          <Clock3 size={15} />
                        </span>
                        <span>
                          <strong>{t.data.title}</strong>
                          <small>
                            {companyName(t.contact_id!)} · {when(t.data.dueAt)}
                          </small>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                  {btn('View all tasks', () => nav('meetings'), false, <ArrowRight size={15} />)}
                </section>
              </div>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Recent conversations</h2>
                    <p>From the first hello to a clear next step.</p>
                  </div>
                  <button className="text-link" onClick={() => nav('calls')}>
                    View all calls <ArrowRight size={15} />
                  </button>
                </div>
                {callTable(calls.slice(0, 5), true)}
              </section>
              <div className="bottom-grid">
                <section className="soft-card">
                  <div className="soft-icon">
                    <Sparkles size={22} />
                  </div>
                  <div>
                    <h3>A knowledgeable first conversation</h3>
                    <p>
                      Vapi orchestrates the call. ElevenLabs provides the voice. Your team stays in
                      control.
                    </p>
                  </div>
                  {btn('Review agent', () => nav('agent'), false, <ArrowUpRight size={16} />)}
                </section>
                <section className="panel readiness-mini">
                  <ShieldCheck size={20} />
                  <div>
                    <h3>{demo ? 'Explore safely in demo' : 'Integration readiness'}</h3>
                    <p>
                      {demo
                        ? 'Every call and delivery here is simulated.'
                        : `${data.integrationStatus.filter((x: Data) => x.ready).length} of ${data.integrationStatus.length} capabilities configured`}
                    </p>
                  </div>
                  <button
                    className="icon-btn"
                    aria-label="View integration readiness"
                    onClick={() => nav('settings')}
                  >
                    <ArrowRight size={18} />
                  </button>
                </section>
              </div>
              <p className="footnote">
                Calls: persisted attempts in the selected period and campaign. Qualification rate:
                qualified calls / evidenced human contacts. Meeting requests show workspace totals.
                Costs are USD; estimates are separate from provider billing.
              </p>
            </>
          )}
          {view === 'leads' && (
            <section className="panel">
              <div className="toolbar">
                <div className="search">
                  <Search size={17} />
                  <input
                    placeholder="Search company, person, tag or contact…"
                    aria-label="Search leads"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
                <div className="inline">
                  <select
                    aria-label="Lead stage"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    {[
                      'All',
                      'New',
                      'Contacted',
                      'Qualified',
                      'Meeting requested',
                      'Won',
                      'Closed',
                      'Suppressed',
                    ].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                  {selected.length > 0 &&
                    btn(
                      `Add ${selected.length} to campaign`,
                      () => setModal({ type: 'addMembers' }),
                      false,
                      <Target size={16} />,
                      !writable,
                    )}
                </div>
              </div>
              {leadsTable(rows('contacts'), true)}
            </section>
          )}
          {view === 'calls' && (
            <section className="panel">
              <div className="toolbar">
                <div className="search">
                  <Search size={17} />
                  <input
                    placeholder="Search contact or company…"
                    aria-label="Search calls"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <select
                  aria-label="Call outcome"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  {[
                    'All',
                    'qualified',
                    'callback',
                    'voicemail',
                    'unknown',
                    'ended',
                    'queued',
                    'in-progress',
                  ].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </div>
              {callTable(
                rows('calls').filter(
                  (c) =>
                    (filter === 'All' || c.data.outcome === filter || c.data.status === filter) &&
                    `${contactName(c.contact_id!)} ${companyName(c.contact_id!)}`
                      .toLowerCase()
                      .includes(search.toLowerCase()),
                ),
              )}
            </section>
          )}
          {view === 'campaigns' && (
            <div className="campaign-grid">
              {rows('campaigns').map((c) => (
                <section className="panel campaign-card" key={c.id}>
                  <div className="campaign-top">
                    <span className="campaign-icon">
                      <Target size={22} />
                    </span>
                    <Chip>{c.data.status}</Chip>
                  </div>
                  <span className="eyebrow">
                    {c.data.type === 'cold' ? 'COLD BUSINESS PROSPECTS' : 'EXISTING ENQUIRIES'}
                  </span>
                  <h2>{c.data.name}</h2>
                  <p>
                    {c.data.description || 'Review selected leads and eligibility before launch.'}
                  </p>
                  <div className="campaign-numbers">
                    <div>
                      <strong>
                        {
                          rows('campaign_memberships').filter((x) => x.data.campaignId === c.id)
                            .length
                        }
                      </strong>
                      <small>Selected leads</small>
                    </div>
                    <div>
                      <strong>
                        {rows('calls').filter((x) => x.data.campaignId === c.id).length}
                      </strong>
                      <small>Call attempts</small>
                    </div>
                    <div>
                      <strong>${c.data.budgetUsd}</strong>
                      <small>Spend cap · USD</small>
                    </div>
                  </div>
                  <div className="campaign-policy">
                    <Clock3 size={15} />
                    {String(c.data.startHour || 9).padStart(2, '0')}:00–{c.data.endHour || 18}:00 ·
                    weekdays · SGT
                    <br />
                    <span>
                      Concurrency {c.data.concurrency} · {c.data.retryLimit} retries · version{' '}
                      {rows('agent_versions').find((x) => x.id === c.data.agentVersionId)?.data
                        .version || '—'}
                    </span>
                  </div>
                  <div className="campaign-actions">
                    {btn(
                      'Review & dry run',
                      async () => {
                        const result = await act({ action: 'campaignPreview', id: c.id }, false);
                        if (result) setModal({ type: 'campaign', id: c.id, eligibility: result });
                      },
                      true,
                      <ShieldCheck size={15} />,
                      !writable,
                    )}
                    {c.data.status === 'Running' &&
                      btn(
                        'Pause',
                        () => void act({ action: 'campaignState', id: c.id, status: 'Paused' }),
                        false,
                        <Pause size={15} />,
                        !writable,
                      )}
                  </div>
                </section>
              ))}
            </div>
          )}
          {view === 'inbox' && (
            <>
              <div className="inline" style={{ marginBottom: 16 }}>
                {btn(
                  'Approved templates',
                  () => setModal({ type: 'templates' }),
                  false,
                  <FileText size={15} />,
                )}
              </div>
              <div className="notice">
                <Mail size={17} />
                <span>
                  Email requires recorded opt-in. Replies arrive only through a configured receiving
                  route. SMS sender:{' '}
                  <strong>
                    {s.smsTwoWay
                      ? 'two-way capable'
                      : 'one-way · use the configured alternative opt-out route'}
                  </strong>
                  .
                </span>
              </div>
              <section className="panel">
                <div className="toolbar">
                  <div className="tabs">
                    {['All', 'draft', 'scheduled', 'inbound', 'failed'].map((x) => (
                      <button
                        key={x}
                        className={filter === x ? 'selected' : ''}
                        onClick={() => setFilter(x)}
                      >
                        {x === 'All' ? 'All activity' : x[0].toUpperCase() + x.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>
                {rows('messages')
                  .filter(
                    (m) =>
                      filter === 'All' || m.data.status === filter || m.data.direction === filter,
                  )
                  .map((m) => (
                    <button
                      className="message-row"
                      key={m.id}
                      onClick={() => setModal({ type: 'message', id: m.id })}
                    >
                      <span
                        className={`message-icon ${m.data.direction === 'inbound' ? 'incoming' : ''}`}
                      >
                        {m.data.channel === 'email' ? (
                          <Mail size={19} />
                        ) : (
                          <MessageSquare size={19} />
                        )}
                      </span>
                      <div>
                        <strong>
                          {m.data.subject || 'SMS conversation'}{' '}
                          <span className="subtle">· {contactName(m.contact_id!)}</span>
                        </strong>
                        <p>{m.data.body?.slice(0, 140)}</p>
                        <small>
                          {companyName(m.contact_id!)} · {when(m.created_at)}
                        </small>
                      </div>
                      <div className="message-status">
                        <Chip>{m.data.status}</Chip>
                        {m.data.simulated && <small>Simulated</small>}
                      </div>
                      <ChevronRight size={17} />
                    </button>
                  ))}
                {!rows('messages').length && (
                  <Empty
                    title="A clear inbox"
                    text="Draft a requested follow-up or wait for a customer reply."
                  />
                )}
              </section>
            </>
          )}
          {view === 'meetings' && (
            <div className="two-columns">
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Meetings & requests</h2>
                    <p>Times shown in Asia/Singapore</p>
                  </div>
                  {btn(
                    'Request meeting',
                    () => setModal({ type: 'meeting' }),
                    false,
                    <Plus size={15} />,
                    !writable,
                  )}
                </div>
                {rows('meetings').map((m) => (
                  <div className="meeting-card" key={m.id}>
                    <div className="inline spread">
                      <span className="date-icon">
                        <CalendarDays size={20} />
                      </span>
                      <Chip>{m.data.status}</Chip>
                    </div>
                    <h3>{m.data.title}</h3>
                    <button className="text-link" onClick={() => openLead(m.contact_id!)}>
                      {companyName(m.contact_id!)}
                    </button>
                    <p>
                      <Clock3 size={14} /> {when(m.data.start)} · 30 minutes
                    </p>
                    <p>{m.data.notes}</p>
                    {m.data.error && <p className="text-red">{m.data.error}</p>}
                    {m.data.status !== 'Confirmed' &&
                      btn(
                        'Book on connected calendar',
                        () => void act({ action: 'bookMeeting', id: m.id }),
                        false,
                        <CalendarDays size={14} />,
                        !writable,
                      )}
                    <small className="block subtle">
                      {m.data.status === 'Confirmed'
                        ? 'Confirmed by Google Calendar. Internal event; no customer invite sent.'
                        : 'Request only. No external booking has been confirmed.'}
                    </small>
                  </div>
                ))}
                {!rows('meetings').length && <Empty title="No meeting requests" />}
              </section>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Team tasks</h2>
                    <p>Human follow-through, in one place</p>
                  </div>
                  <ListTodo size={19} />
                </div>
                {rows('tasks').map((t) => (
                  <div className="task-row" key={t.id}>
                    <button
                      className={`task-check ${t.data.status === 'Completed' ? 'checked' : ''}`}
                      aria-label={`Complete ${t.data.title}`}
                      disabled={!writable || t.data.status === 'Completed'}
                      onClick={() => void act({ action: 'completeTask', id: t.id })}
                    >
                      {t.data.status === 'Completed' && <Check size={15} />}
                    </button>
                    <div>
                      <strong>{t.data.title}</strong>
                      <button className="subtle text-link" onClick={() => openLead(t.contact_id!)}>
                        {companyName(t.contact_id!)}
                      </button>
                      <small>
                        {when(t.data.dueAt)} · {t.data.owner}
                      </small>
                    </div>
                  </div>
                ))}
              </section>
            </div>
          )}
          {view === 'agent' && (
            <>
              <div className="two-columns">
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Conversation configuration</h2>
                      <p>Versioned · changes apply to new campaigns</p>
                    </div>
                    <Sparkles size={20} />
                  </div>
                  {(() => {
                    const a = rows('agent_versions')[0];
                    return a ? (
                      <div className="padded">
                        <div className="inline spread">
                          <Chip>Version {a.data.version}</Chip>
                          <Chip tone="green">Reviewed</Chip>
                        </div>
                        <dl className="definition">
                          <dt>Voice orchestration</dt>
                          <dd>Vapi</dd>
                          <dt>Speech synthesis</dt>
                          <dd>ElevenLabs · {a.data.voiceModel}</dd>
                          <dt>Stock voice</dt>
                          <dd>{a.data.voiceId}</dd>
                          <dt>Language model</dt>
                          <dd>
                            {a.data.llmProvider} / {a.data.llmModel}
                          </dd>
                          <dt>Speech recognition</dt>
                          <dd>
                            {a.data.sttProvider} / {a.data.sttModel}
                          </dd>
                          <dt>Maximum call</dt>
                          <dd>{a.data.maxDurationSeconds / 60} minutes</dd>
                          <dt>Fallback voice</dt>
                          <dd>OpenAI shimmer / tts-1 · best effort</dd>
                        </dl>
                        <div className="tag-list">
                          {a.data.keyterms.map((k: string) => (
                            <span key={k}>{k}</span>
                          ))}
                        </div>
                        <div className="inline wrap">
                          {btn(
                            'Edit new version',
                            () => setModal({ type: 'agentForm', id: a.id }),
                            true,
                            <SlidersHorizontal size={15} />,
                            !admin,
                          )}
                          {btn(
                            'Publish to Vapi',
                            () => void act({ action: 'publishVapi', id: a.id }),
                            false,
                            <Upload size={15} />,
                            !admin,
                          )}
                        </div>
                        <p className="footnote">
                          Publishing creates saved cold/enquiry assistants. No call is placed.
                          Existing campaigns retain their pinned version.
                        </p>
                        {!demo && (
                          <Link className="btn" href="/voice-test">
                            <Mic size={15} /> Browser voice test
                          </Link>
                        )}
                      </div>
                    ) : (
                      <Empty
                        title="No agent version"
                        text="Create an approved configuration to use in campaigns."
                      />
                    );
                  })()}
                </section>
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Knowledge library</h2>
                      <p>Approved facts only reach the agent</p>
                    </div>
                    {btn(
                      'Add source',
                      () => setModal({ type: 'knowledge' }),
                      false,
                      <Plus size={15} />,
                      !admin,
                    )}
                  </div>
                  {rows('knowledge_sources').map((k) => (
                    <button
                      key={k.id}
                      className="knowledge-row"
                      onClick={() => setModal({ type: 'knowledgeDetail', id: k.id })}
                    >
                      <FileText size={20} />
                      <div>
                        <strong>{k.data.title}</strong>
                        <small>{k.data.url || 'Manual knowledge source'}</small>
                      </div>
                      <Chip>{k.data.status}</Chip>
                    </button>
                  ))}
                  <div className="padded">
                    <h3>Pronunciation glossary</h3>
                    <p className="subtle">RO → “R O” · UF → “U F” · CIP → “C I P”</p>
                    <p className="footnote">
                      Test recognition with Singapore speakers, email spelling and factory noise. A
                      natural voice does not improve transcription accuracy. Conversation latency is
                      unavailable until supported provider timing data is captured.
                    </p>
                  </div>
                </section>
              </div>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Version history</h2>
                    <p>Reviewable configuration snapshots</p>
                  </div>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Version</th>
                        <th>Created · SGT</th>
                        <th>Model</th>
                        <th>Voice</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {rows('agent_versions').map((a) => (
                        <tr key={a.id}>
                          <td>Version {a.data.version}</td>
                          <td>{when(a.created_at)}</td>
                          <td>{a.data.llmModel}</td>
                          <td>{a.data.voiceId}</td>
                          <td>
                            <button
                              className="text-link"
                              onClick={() => setModal({ type: 'agentView', id: a.id })}
                            >
                              Review
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
          {view === 'settings' && (
            <>
              <div className="two-columns">
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Integration readiness</h2>
                      <p>
                        {demo
                          ? 'Demo works without provider keys'
                          : 'Configuration checks only; provider provisioning must be verified'}
                      </p>
                    </div>
                    <Zap size={19} />
                  </div>
                  {data.integrationStatus.map((i: Data) => (
                    <div className="integration-row" key={i.capability}>
                      <div>
                        <strong>{i.name}</strong>
                        <small>
                          {i.ready
                            ? 'Environment values present; verify in provider dashboard'
                            : `Missing: ${i.missing.join(', ')}`}
                        </small>
                      </div>
                      <Chip tone={i.ready ? 'green' : 'amber'}>
                        {i.ready ? 'Configured' : 'Setup required'}
                      </Chip>
                    </div>
                  ))}
                  <div className="padded">
                    <p className="footnote">
                      Set secrets on the server using .env.example and INTEGRATIONS.md. A Vapi voice
                      number, SMS sender, email receiving route and calendar are separate
                      capabilities.
                    </p>
                    <a
                      className="text-link"
                      href="https://docs.vapi.ai/providers/voice/elevenlabs"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Vapi + ElevenLabs setup <ArrowUpRight size={14} />
                    </a>
                  </div>
                </section>
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Outreach controls</h2>
                      <p>Applied again immediately before worker dispatch</p>
                    </div>
                    <ShieldCheck size={20} />
                  </div>
                  <div className="padded">
                    <div className="control-summary">
                      <span>New outreach</span>
                      <Chip tone={s.stopOutreach ? 'red' : 'green'}>
                        {s.stopOutreach ? 'Stopped' : 'Enabled'}
                      </Chip>
                    </div>
                    <div className="control-summary">
                      <span>Operator activation</span>
                      <Chip>
                        {s.activated ? 'Activated' : demo ? 'Demo simulation only' : 'Inactive'}
                      </Chip>
                    </div>
                    <div className="control-summary">
                      <span>Organisation concurrency</span>
                      <strong>{s.concurrency}</strong>
                    </div>
                    <div className="control-summary">
                      <span>Approximate spend cap</span>
                      <strong>{fmtUsd(s.budgetUsd || 0)}</strong>
                    </div>
                    <div className="control-summary">
                      <span>Contact cooldown</span>
                      <strong>{s.cooldownHours} hours</strong>
                    </div>
                    <div className="control-summary">
                      <span>Retention target</span>
                      <strong>{s.retentionDays} days</strong>
                    </div>
                    <div className="inline wrap">
                      {btn(
                        'Edit controls',
                        () => setModal({ type: 'settingsForm' }),
                        true,
                        <Settings2 size={15} />,
                        !admin,
                      )}
                      {!demo &&
                        !s.activated &&
                        btn(
                          'Activate restricted outreach',
                          () => setModal({ type: 'activate' }),
                          false,
                          <ShieldCheck size={15} />,
                          !admin,
                        )}
                    </div>
                    <p className="footnote">
                      Stopping or pausing prevents new work. Active calls continue to their
                      configured duration limit. Spend caps are estimates until provider billing
                      arrives.
                    </p>
                  </div>
                </section>
              </div>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Cost planning · USD</h2>
                    <p>
                      Editable assumptions dated {s.assumptionsDate || '2026-12-14'} · excludes
                      taxes, number rental and fixed platform charges
                    </p>
                  </div>
                </div>
                <div className="cost-grid">
                  <div>
                    <small>Voice / minute</small>
                    <strong>{fmtUsd(s.estimatedMinuteUsd || 0)}</strong>
                  </div>
                  <div>
                    <small>SMS / message</small>
                    <strong>{fmtUsd(s.estimatedSmsUsd || 0)}</strong>
                  </div>
                  <div>
                    <small>Email / message</small>
                    <strong>{fmtUsd(s.estimatedEmailUsd || 0)}</strong>
                  </div>
                  <div>
                    <small>100 calls × 3 minutes · estimate</small>
                    <strong>{fmtUsd(300 * (s.estimatedMinuteUsd || 0))}</strong>
                  </div>
                </div>
              </section>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Team access</h2>
                    <p>
                      Invite accounts through Supabase; add membership using the documented admin
                      command
                    </p>
                  </div>
                </div>
                {data.memberships.map((m: Data) => (
                  <div className="integration-row" key={m.user_id}>
                    <div>
                      <strong>{m.email || 'Team member'}</strong>
                      <small>
                        {m.user_id === data.context.userId
                          ? 'Current account'
                          : 'Organisation member'}
                      </small>
                    </div>
                    <select
                      aria-label={`Role for ${m.email}`}
                      value={m.role}
                      disabled={!admin || m.user_id === data.context.userId}
                      onChange={(e) =>
                        void act({ action: 'changeRole', userId: m.user_id, role: e.target.value })
                      }
                    >
                      {['admin', 'sales', 'viewer'].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </div>
                ))}
                {!demo && (
                  <div className="padded">
                    {btn('Sign out', async () => {
                      await fetch('/api/auth', { method: 'DELETE' });
                      router.push('/login');
                    })}
                  </div>
                )}
              </section>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Background jobs</h2>
                    <p>Persistent leases · ambiguous external actions require reconciliation</p>
                  </div>
                </div>
                {data.jobs.length ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Work</th>
                          <th>Contact</th>
                          <th>Status</th>
                          <th>Reason / run time</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {data.jobs.map((j: Data) => (
                          <tr key={j.id}>
                            <td>{j.kind}</td>
                            <td>{contactName(j.contact_id)}</td>
                            <td>
                              <Chip>{j.state}</Chip>
                            </td>
                            <td className="job-reason">{j.error || when(j.run_at)}</td>
                            <td>
                              <div className="inline">
                                {j.state === 'ambiguous' &&
                                  ['call', 'book'].includes(j.kind) &&
                                  btn(
                                    'Reconcile',
                                    () => void act({ action: 'reconcileJob', id: j.id }),
                                    false,
                                    undefined,
                                    !writable,
                                  )}
                                {j.state === 'failed' &&
                                  btn(
                                    'Retry',
                                    () => void act({ action: 'retryJob', id: j.id }),
                                    false,
                                    undefined,
                                    !writable,
                                  )}
                                {['queued', 'failed'].includes(j.state) &&
                                  btn(
                                    'Cancel',
                                    () => void act({ action: 'cancelJob', id: j.id }),
                                    false,
                                    undefined,
                                    !writable,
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
                    title="No queued work"
                    text="Campaign calls and approved sends will appear here."
                  />
                )}
              </section>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Suppression register</h2>
                    <p>Channel, source and reason are preserved</p>
                  </div>
                </div>
                {rows('suppressions').map((x) => (
                  <div className="integration-row" key={x.id}>
                    <div>
                      <strong>
                        {contactName(x.contact_id!)} · {x.data.channel}
                      </strong>
                      <small>
                        {x.data.reason} · {x.data.source} · {when(x.created_at)}
                      </small>
                    </div>
                    <Chip>Suppressed</Chip>
                  </div>
                ))}
              </section>
            </>
          )}
          <footer className="workspace-footer">
            <span>
              <Droplets size={14} /> Engineered for better conversations.
            </span>
            <span>World Technologies · AI Sales Workspace</span>
          </footer>
        </main>
      </div>
      {modal && (
        <Modal
          title={
            modal.type === 'lead'
              ? activeLead?.data.company || 'Lead'
              : modal.type === 'call'
                ? 'Conversation detail'
                : modal.type === 'import'
                  ? 'Import leads from CSV'
                  : modal.type === 'campaign'
                    ? 'Campaign eligibility & launch'
                    : modal.type === 'leadForm'
                      ? modal.id
                        ? 'Correct lead details'
                        : 'Add a new lead'
                      : modal.type === 'message'
                        ? 'Follow-up conversation'
                        : modal.type === 'settingsForm'
                          ? 'Workspace controls'
                          : modal.type === 'agentForm'
                            ? 'Create a reviewed agent version'
                            : modal.type === 'compose'
                              ? 'Compose follow-up'
                              : modal.type === 'meeting'
                                ? 'Request an engineer meeting'
                                : modal.type === 'task'
                                  ? 'Create a team task'
                                  : modal.type === 'addMembers'
                                    ? 'Add selected leads to a campaign'
                                    : modal.type === 'campaignForm'
                                      ? 'Create campaign'
                                      : modal.type === 'activate'
                                        ? 'Explicit operator activation'
                                        : 'Knowledge & configuration'
          }
          onClose={() => setModal(null)}
          wide={['lead', 'call', 'import', 'agentForm', 'agentView'].includes(modal.type)}
        >
          {modal.type === 'lead' && activeLead && (
            <>
              <div className="detail-top">
                <div>
                  <h3>{activeLead.data.name}</h3>
                  <p>
                    {activeLead.data.role || 'Role not disclosed'} · {activeLead.data.location}
                  </p>
                  <div className="inline">
                    <Chip>{activeLead.data.stage}</Chip>
                    {activeLead.data.demo && <Chip>Fictional record</Chip>}
                  </div>
                </div>
                <div className="inline wrap">
                  {btn(
                    'Edit details',
                    () => setModal({ type: 'leadForm', id: activeLead.id }),
                    false,
                    <Settings2 size={14} />,
                    !writable,
                  )}
                  {btn(
                    'Do not contact',
                    () => setModal({ type: 'suppress', id: activeLead.id }),
                    false,
                    <Square size={14} />,
                    !writable || activeLead.data.suppressed,
                  )}
                </div>
              </div>
              <div className="two-columns detail-columns">
                <div>
                  <h3>Contact & requirements</h3>
                  <dl className="definition">
                    <dt>Email</dt>
                    <dd>{activeLead.data.email || 'Not provided'}</dd>
                    <dt>Phone</dt>
                    <dd>{activeLead.data.phone || 'Not provided'}</dd>
                    <dt>Service</dt>
                    <dd>{activeLead.data.service || 'Unknown'}</dd>
                    <dt>Equipment</dt>
                    <dd>{activeLead.data.equipment || 'Unknown'}</dd>
                    <dt>Pain points</dt>
                    <dd>{activeLead.data.painPoints || 'Not disclosed'}</dd>
                    <dt>Timeline</dt>
                    <dd>{activeLead.data.timeline || 'Not disclosed'}</dd>
                    <dt>Budget</dt>
                    <dd>{activeLead.data.budget || 'Not disclosed'}</dd>
                    <dt>Source / owner</dt>
                    <dd>
                      {activeLead.data.source} / {activeLead.data.owner}
                    </dd>
                  </dl>
                  <h3>Channel permissions</h3>
                  <div className="tag-list">
                    {['voice', 'email', 'sms'].map((c) => (
                      <Chip key={c} tone={activeLead.data[c + 'Permission'] ? 'green' : 'amber'}>
                        {c}: {activeLead.data[c + 'Permission'] ? 'permitted' : 'not granted'}
                      </Chip>
                    ))}
                  </div>
                  <p className="footnote">
                    Basis: {activeLead.data.basis || 'Review required'}. A recorded phone
                    conversation does not grant email or SMS permission.
                  </p>
                  <h3>Campaign membership</h3>
                  {rows('campaign_memberships')
                    .filter((x) => x.contact_id === activeLead.id)
                    .map((m) => (
                      <p key={m.id}>
                        {rows('campaigns').find((c) => c.id === m.data.campaignId)?.data.name ||
                          'Campaign'}
                      </p>
                    ))}
                  <div className="inline wrap">
                    {btn(
                      'Draft follow-up',
                      () => setModal({ type: 'compose', leadId: activeLead.id }),
                      true,
                      <Mail size={14} />,
                      !writable,
                    )}
                    {btn(
                      'Meeting request',
                      () => setModal({ type: 'meeting', leadId: activeLead.id }),
                      false,
                      <CalendarDays size={14} />,
                      !writable,
                    )}
                    {btn(
                      'Schedule requested callback',
                      () => setModal({ type: 'callback', id: activeLead.id }),
                      false,
                      <Clock3 size={14} />,
                      !writable,
                    )}
                    {demo &&
                      btn(
                        'Simulate call',
                        () => setModal({ type: 'simulate', id: activeLead.id }),
                        false,
                        <Play size={14} />,
                        !writable,
                      )}
                  </div>
                </div>
                <div>
                  <h3>Activity timeline</h3>
                  <div className="timeline">
                    {['calls', 'messages', 'tasks', 'meetings', 'audit_entries']
                      .flatMap((type) =>
                        rows(type)
                          .filter((x) => x.contact_id === activeLead.id)
                          .map((x) => ({ ...x, type })),
                      )
                      .sort(
                        (a, b) =>
                          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
                      )
                      .slice(0, 30)
                      .map((x) => (
                        <div key={x.id} className="timeline-item">
                          <span className="timeline-dot" />
                          <small>{when(x.created_at)}</small>
                          <strong>
                            {x.type === 'calls'
                              ? 'Call · ' + (x.data.outcome || x.data.status)
                              : x.type === 'messages'
                                ? `${x.data.channel} · ${x.data.status}`
                                : x.type === 'audit_entries'
                                  ? 'Staff / system correction'
                                  : x.data.title}
                          </strong>
                          <p>
                            {x.data.summary ||
                              x.data.body ||
                              x.data.action ||
                              x.data.notes ||
                              x.data.status}
                          </p>
                          {x.type === 'calls' && (
                            <button
                              className="text-link"
                              onClick={() => setModal({ type: 'call', id: x.id })}
                            >
                              Review conversation
                            </button>
                          )}
                          {x.type === 'audit_entries' && (
                            <details>
                              <summary>Review change evidence</summary>
                              <pre>
                                {JSON.stringify(
                                  { before: x.data.before, after: x.data.after },
                                  null,
                                  2,
                                )}
                              </pre>
                            </details>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            </>
          )}
          {modal.type === 'leadForm' && (
            <form
              onSubmit={(e) =>
                formSubmit(e, (d) => {
                  const prior = modal.id ? lead(modal.id)?.data : {};
                  void act({
                    action: modal.id ? 'updateLead' : 'createLead',
                    id: modal.id,
                    data: {
                      ...prior,
                      ...d,
                      voicePermission: d.voicePermission === 'on',
                      emailPermission: d.emailPermission === 'on',
                      smsPermission: d.smsPermission === 'on',
                    },
                  });
                })
              }
            >
              <div className="form-grid">
                {leadFields.map(([key, label]) => (
                  <Field key={key} label={label}>
                    <input
                      name={key}
                      defaultValue={
                        modal.id
                          ? lead(modal.id)?.data[key]
                          : key === 'owner'
                            ? 'Unassigned'
                            : key === 'source'
                              ? 'Manual'
                              : key === 'location'
                                ? 'Singapore'
                                : ''
                      }
                      required={['name', 'company'].includes(key)}
                      type={key === 'email' ? 'email' : 'text'}
                    />
                  </Field>
                ))}
                <Field label="Lead stage">
                  <select name="stage" defaultValue={modal.id ? lead(modal.id)?.data.stage : 'New'}>
                    {[
                      'New',
                      'Contacted',
                      'Qualified',
                      'Meeting requested',
                      'Won',
                      'Closed',
                      'Suppressed',
                    ].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="notice">
                Record permission only when you have reviewed its source, time and purpose. Imports
                start with no channel permission.
              </div>
              {['voice', 'email', 'sms'].map((c) => (
                <label className="check-label" key={c}>
                  <input
                    type="checkbox"
                    name={c + 'Permission'}
                    defaultChecked={!!(modal.id && lead(modal.id)?.data[c + 'Permission'])}
                  />
                  {c} contact permitted for the reviewed purpose
                </label>
              ))}
              <button className="btn primary" disabled={busy}>
                Save lead
              </button>
            </form>
          )}
          {modal.type === 'suppress' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) => void act({ action: 'suppress', id: modal.id, reason: d.reason }),
                )
              }
            >
              <p>
                Stops new outreach and cancels pending calls and messages for this contact and
                matching destinations. An active call is not ended by this control.
              </p>
              <Field label="Reason">
                <input name="reason" required maxLength={500} />
              </Field>
              <button className="btn danger" disabled={busy}>
                Save do-not-contact request
              </button>
            </form>
          )}
          {modal.type === 'simulate' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) => void act({ action: 'demoCall', id: modal.id, campaignId: d.campaignId }),
                )
              }
            >
              <div className="notice">
                Simulation only. The worker will generate call events, a summary and a draft through
                the same domain logic. Calling-window time is bypassed for this explicit demo
                action; permission, suppression and cooldown still apply.
              </div>
              <Field label="Campaign">
                <select name="campaignId">
                  {rows('campaigns')
                    .filter((c) => c.data.status !== 'Archived')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.data.name}
                      </option>
                    ))}
                </select>
              </Field>
              <button className="btn primary" disabled={busy}>
                Queue simulated call
              </button>
            </form>
          )}
          {modal.type === 'import' && (
            <>
              <p>
                UTF-8 CSV · maximum 1 MB / 1,000 rows. Review mappings and errors before import. No
                phone-only merging or automatic permission grants.
              </p>
              <div className="inline wrap">
                <input
                  aria-label="Choose CSV file"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 1000000) {
                      setToast('CSV exceeds 1 MB limit');
                      return;
                    }
                    setCsv(await file.text());
                    setPreview(null);
                  }}
                />
                <a className="text-link" href="/sample-leads.csv" download>
                  Download sample CSV
                </a>
              </div>
              <Field label="CSV content">
                <textarea
                  rows={5}
                  value={csv}
                  onChange={(e) => {
                    setCsv(e.target.value);
                    setPreview(null);
                  }}
                  placeholder="company,name,email,phone…"
                />
              </Field>
              {csv && (
                <details open>
                  <summary>Column mapping</summary>
                  <div className="form-grid">
                    {csv
                      .split(/\r?\n/)[0]
                      .split(',')
                      .map((header, i) => {
                        const key = header.replace(/^"|"$/g, '').trim();
                        return (
                          <Field key={i} label={key}>
                            <select
                              value={mapping[key] || key}
                              onChange={(e) => {
                                setMapping({ ...mapping, [key]: e.target.value });
                                setPreview(null);
                              }}
                            >
                              {[...new Set([key, ...leadFields.map((x) => x[0])])].map((k) => (
                                <option key={k}>{k}</option>
                              ))}
                            </select>
                          </Field>
                        );
                      })}
                  </div>
                </details>
              )}
              <div className="inline">
                {btn(
                  'Validate & preview',
                  async () => {
                    const result = await act({ action: 'importPreview', csv, mapping }, false);
                    if (result) setPreview(result);
                  },
                  false,
                  <CheckCircle2 size={15} />,
                  !csv,
                )}
                {preview &&
                  btn(
                    `Import ${preview.length} leads`,
                    async () => {
                      const r = await act({ action: 'import', csv, mapping });
                      if (r) {
                        setToast(
                          `Imported ${r.count} leads. Review contact basis before outreach.`,
                        );
                        nav('leads');
                      }
                    },
                    true,
                    <Upload size={15} />,
                    preview.some((x) => x.errors.length > 0) || !preview.length,
                  )}
              </div>
              {preview && (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Company</th>
                        <th>Contact / E.164</th>
                        <th>Validation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.map((x) => (
                        <tr key={x.row}>
                          <td>{x.row}</td>
                          <td>{x.data?.company || '—'}</td>
                          <td>
                            {x.data?.name}
                            <small className="block">{x.data?.phone}</small>
                          </td>
                          <td>
                            {x.errors.length ? (
                              <span className="text-red">{x.errors.join('; ')}</span>
                            ) : (
                              <Chip>Ready for review</Chip>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
          {modal.type === 'call' &&
            (() => {
              const c = rows('calls').find((x) => x.id === modal.id);
              return c ? (
                <>
                  <div className="detail-top">
                    <div>
                      <h3>{companyName(c.contact_id!)}</h3>
                      <p>
                        {contactName(c.contact_id!)} · {when(c.created_at)}
                      </p>
                    </div>
                    <div className="inline">
                      <Chip>{c.data.outcome || c.data.status}</Chip>
                      {c.data.simulated && <Chip>Simulated</Chip>}
                    </div>
                  </div>
                  <div className="two-columns">
                    <div>
                      <h3>Conversation summary</h3>
                      <p>
                        {c.data.summary || 'Analysis pending. Unknown is not a successful outcome.'}
                      </p>
                      <dl className="definition">
                        <dt>Ended reason</dt>
                        <dd>{c.data.endedReason || 'Not reported'}</dd>
                        <dt>Provider cost</dt>
                        <dd>
                          {c.data.providerCostUsd != null
                            ? fmtUsd(c.data.providerCostUsd)
                            : 'Not reported'}
                        </dd>
                        <dt>Estimated cost</dt>
                        <dd>{fmtUsd(c.data.estimatedCostUsd || 0)}</dd>
                        <dt>Human contact</dt>
                        <dd>
                          {c.data.humanContact == null
                            ? 'Unknown'
                            : c.data.humanContact
                              ? 'Evidenced'
                              : 'No'}
                        </dd>
                        <dt>Conversation latency</dt>
                        <dd>Unavailable · provider timing not captured</dd>
                        <dt>Recording</dt>
                        <dd>
                          {c.data.recordingAvailable ? (
                            <audio controls preload="none" src={`/api/recordings/${c.id}`} />
                          ) : (
                            c.data.recordingUnavailable || 'Recording disabled / unavailable'
                          )}
                        </dd>
                      </dl>
                      <h3>Extracted information · advisory</h3>
                      <p className="footnote">
                        Review against the transcript. No AI score is treated as an objective fact.
                      </p>
                      <dl className="definition">
                        {Object.entries(c.data.analysis || {})
                          .filter(([k]) => k !== 'evidence')
                          .map(([k, v]) => (
                            <div className="definition-row" key={k}>
                              <dt>{k.replace(/([A-Z])/g, ' $1')}</dt>
                              <dd>{v == null ? 'Unknown' : String(v)}</dd>
                            </div>
                          ))}
                      </dl>
                      {c.data.analysis?.evidence?.map((e: Data, i: number) => (
                        <blockquote key={i}>
                          <strong>{e.field}</strong> “{e.quote}”
                        </blockquote>
                      ))}
                      <h3>Tool results</h3>
                      {rows('call_events')
                        .filter((e) => e.data.callId === c.id && e.data.toolCallId)
                        .map((e) => (
                          <pre key={e.id}>
                            {JSON.stringify({ name: e.data.name, result: e.data.result }, null, 2)}
                          </pre>
                        ))}
                      {!rows('call_events').some(
                        (e) => e.data.callId === c.id && e.data.toolCallId,
                      ) && <p className="subtle">No tool results recorded.</p>}
                    </div>
                    <div>
                      <h3>Speaker-labelled transcript</h3>
                      <div className="transcript">
                        {(c.data.transcript || []).map((t: Data, i: number) => (
                          <div
                            className={`transcript-turn ${t.role === 'user' ? 'customer' : ''}`}
                            key={i}
                          >
                            <small>
                              {t.role === 'user' ? 'Customer' : 'World Technologies AI'}
                            </small>
                            <p>{t.text}</p>
                          </div>
                        ))}
                        {!c.data.transcript?.length && (
                          <Empty
                            title="Transcript unavailable"
                            text="Only supported provider events and final artifacts appear here."
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : null;
            })()}
          {modal.type === 'campaignForm' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) =>
                    void act({
                      action: 'createCampaign',
                      data: {
                        ...d,
                        budgetUsd: Number(d.budgetUsd),
                        retryLimit: Number(d.retryLimit),
                        retryHours: Number(d.retryHours),
                        startHour: Number(d.startHour),
                        endHour: Number(d.endHour),
                      },
                    }),
                )
              }
            >
              <Field label="Campaign name">
                <input name="name" required />
              </Field>
              <Field label="Conversation type">
                <select name="type">
                  <option value="cold">Cold business introduction</option>
                  <option value="enquiry">Existing enquiry follow-up</option>
                </select>
              </Field>
              <div className="form-grid">
                {[
                  ['budgetUsd', 'Spend cap · USD', 30],
                  ['retryLimit', 'Unattended retries · max 3', 1],
                  ['retryHours', 'Retry interval · hours', 48],
                  ['startHour', 'Weekday start hour · SGT', 9],
                  ['endHour', 'Weekday end hour · SGT', 18],
                ].map(([key, label, value]) => (
                  <Field key={key} label={String(label)}>
                    <input
                      name={String(key)}
                      type="number"
                      min={key === 'retryLimit' ? 0 : 1}
                      max={key === 'retryLimit' ? 3 : undefined}
                      defaultValue={value}
                      required
                    />
                  </Field>
                ))}
              </div>
              <p className="footnote">
                Starts as a draft, one concurrent call. Agent configuration is pinned to the current
                reviewed version. Add leads from the Leads view.
              </p>
              <button className="btn primary" disabled={busy}>
                Create draft campaign
              </button>
            </form>
          )}
          {modal.type === 'addMembers' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) => void act({ action: 'addMembers', id: d.campaignId, contactIds: selected }),
                )
              }
            >
              <p>{selected.length} selected leads. Adding a lead does not authorise contact.</p>
              <Field label="Campaign">
                <select name="campaignId">
                  {rows('campaigns')
                    .filter((c) => c.data.status !== 'Archived')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.data.name}
                      </option>
                    ))}
                </select>
              </Field>
              <button className="btn primary" disabled={busy}>
                Add selected leads
              </button>
            </form>
          )}
          {modal.type === 'campaign' &&
            (() => {
              const c = rows('campaigns').find((x) => x.id === modal.id);
              return c ? (
                <>
                  <div className="notice">
                    {demo
                      ? 'Demo launch queues simulated calls only.'
                      : 'Starting queues real provider calls after all worker checks pass.'}{' '}
                    Pausing stops new work; active calls continue.
                  </div>
                  <h3>{c.data.name}</h3>
                  <p>
                    {modal.eligibility.filter((x: Data) => !x.reasons.length).length} eligible /{' '}
                    {modal.eligibility.length} selected. Window: weekdays {c.data.startHour}:00–
                    {c.data.endHour}:00 SGT. Approximate cap: {fmtUsd(c.data.budgetUsd)}.
                  </p>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Lead</th>
                          <th>Eligibility</th>
                        </tr>
                      </thead>
                      <tbody>
                        {modal.eligibility.map((x: Data) => (
                          <tr key={x.id}>
                            <td>
                              {x.company}
                              <small className="block">{x.name}</small>
                            </td>
                            <td>
                              {x.reasons.length ? x.reasons.join('; ') : <Chip>Eligible</Chip>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!modal.eligibility.length && (
                    <Empty
                      title="Choose campaign leads first"
                      text="Select leads in the Leads view, then add them to this campaign."
                    />
                  )}
                  <div className="inline wrap">
                    {c.data.status !== 'Archived' &&
                      btn(
                        demo ? 'Start demo campaign' : 'Start real campaign',
                        () => void act({ action: 'campaignState', id: c.id, status: 'Running' }),
                        true,
                        <Play size={15} />,
                        !modal.eligibility.some((x: Data) => !x.reasons.length) || !writable,
                      )}
                    {c.data.status === 'Running' &&
                      btn(
                        'Pause new work',
                        () => void act({ action: 'campaignState', id: c.id, status: 'Paused' }),
                        false,
                        <Pause size={15} />,
                        !writable,
                      )}
                    {c.data.status !== 'Archived' &&
                      btn(
                        'Archive',
                        () => void act({ action: 'campaignState', id: c.id, status: 'Archived' }),
                        false,
                        undefined,
                        !writable,
                      )}
                  </div>
                  <details>
                    <summary>Agent instructions used by this campaign</summary>
                    <pre>
                      {JSON.stringify(
                        rows('agent_versions').find((a) => a.id === c.data.agentVersionId)?.data,
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </>
              ) : null;
            })()}
          {modal.type === 'compose' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) =>
                    void act({
                      action: 'createDraft',
                      contactId: d.contactId,
                      data: { channel: d.channel, subject: d.subject, body: d.body },
                    }),
                )
              }
            >
              <Field label="Contact">
                <select name="contactId" defaultValue={modal.leadId} required>
                  {rows('contacts').map((l) => (
                    <option value={l.id} key={l.id}>
                      {l.data.company} · {l.data.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Channel">
                <select name="channel">
                  <option value="email">Email · opt-in required</option>
                  <option value="sms">SMS · opt-in required</option>
                </select>
              </Field>
              <Field label="Subject">
                <input name="subject" defaultValue="Requested follow-up from World Technologies" />
              </Field>
              <Field label="Message">
                <textarea
                  name="body"
                  rows={6}
                  required
                  defaultValue="Thank you for your enquiry. An engineer can review your water-treatment requirements. Please let us know a suitable time to speak."
                />
              </Field>
              <button className="btn primary" disabled={busy}>
                Save for review
              </button>
            </form>
          )}
          {modal.type === 'message' &&
            (() => {
              const m = rows('messages').find((x) => x.id === modal.id);
              return m ? (
                <>
                  <div className="detail-top">
                    <div>
                      <h3>{m.data.subject || 'SMS conversation'}</h3>
                      <p>
                        {contactName(m.contact_id!)} · {companyName(m.contact_id!)}
                      </p>
                    </div>
                    <Chip>{m.data.status}</Chip>
                  </div>
                  {m.data.simulated && (
                    <div className="notice">Demo message. No real email or SMS was delivered.</div>
                  )}
                  {m.data.channel === 'sms' && !s.smsTwoWay && (
                    <div className="notice">
                      One-way sender. Inbound replies and STOP handling are unavailable on this
                      sender. The configured alternative opt-out route is appended to real SMS.
                    </div>
                  )}
                  {m.data.status === 'draft' ? (
                    <form
                      onSubmit={(e) =>
                        formSubmit(
                          e,
                          (d) => void act({ action: 'editDraft', id: m.id, body: d.body }, false),
                        )
                      }
                    >
                      <Field label="Review message">
                        <textarea name="body" rows={7} defaultValue={m.data.body} />
                      </Field>
                      <button className="btn" disabled={busy || !writable}>
                        Save edits
                      </button>
                    </form>
                  ) : (
                    <div className="message-body">{m.data.body}</div>
                  )}
                  <p className="footnote">
                    {when(m.created_at)} · {m.data.channel} · {m.data.direction}. No opens or reads
                    are inferred.
                  </p>
                  {m.data.deliveryError && <p className="error-box">{m.data.deliveryError}</p>}
                  {m.data.status === 'draft' && (
                    <form
                      onSubmit={(e) =>
                        formSubmit(
                          e,
                          (d) =>
                            void act({
                              action: 'send',
                              id: m.id,
                              runAt: d.runAt
                                ? new Date(d.runAt + ':00+08:00').toISOString()
                                : undefined,
                            }),
                        )
                      }
                    >
                      <Field label="Optional schedule · Singapore time">
                        <input name="runAt" type="datetime-local" />
                      </Field>
                      <button className="btn primary" disabled={busy || !writable}>
                        {demo ? 'Approve simulated delivery' : 'Approve & queue send'}
                      </button>
                    </form>
                  )}
                  {demo && m.data.direction === 'outbound' && (
                    <form
                      className="reply-form"
                      onSubmit={(e) =>
                        formSubmit(
                          e,
                          (d) => void act({ action: 'demoReply', id: m.id, body: d.body }),
                        )
                      }
                    >
                      <Field label="Simulate a customer reply">
                        <textarea
                          name="body"
                          rows={3}
                          required
                          placeholder="Please arrange an engineer discussion next week."
                        />
                      </Field>
                      <button
                        className="btn"
                        disabled={busy || !writable || (m.data.channel === 'sms' && !s.smsTwoWay)}
                      >
                        Simulate reply
                      </button>
                    </form>
                  )}
                  <h3>Lead’s channel history</h3>
                  {rows('messages')
                    .filter(
                      (x) => x.contact_id === m.contact_id && x.data.channel === m.data.channel,
                    )
                    .map((x) => (
                      <div key={x.id} className="thread-message">
                        <Chip>
                          {x.data.direction} · {x.data.status}
                        </Chip>
                        <p>{x.data.body}</p>
                        <small>{when(x.created_at)}</small>
                      </div>
                    ))}
                </>
              ) : null;
            })()}
          {['task', 'meeting'].includes(modal.type) && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) =>
                    void act(
                      modal.type === 'task'
                        ? {
                            action: 'createTask',
                            contactId: d.contactId,
                            data: {
                              title: d.title,
                              owner: d.owner,
                              dueAt: new Date(d.time + ':00+08:00').toISOString(),
                            },
                          }
                        : {
                            action: 'meetingRequest',
                            contactId: d.contactId,
                            title: d.title,
                            start: new Date(d.time + ':00+08:00').toISOString(),
                            notes: d.notes,
                          },
                    ),
                )
              }
            >
              <Field label="Contact">
                <select name="contactId" defaultValue={modal.leadId}>
                  {rows('contacts').map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.data.company} · {l.data.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Title">
                <input
                  name="title"
                  required
                  defaultValue={modal.type === 'meeting' ? 'Engineer discussion' : ''}
                />
              </Field>
              <Field
                label={
                  modal.type === 'task'
                    ? 'Due · Singapore time'
                    : 'Requested start · Singapore time'
                }
              >
                <input name="time" type="datetime-local" required />
              </Field>
              {modal.type === 'task' ? (
                <Field label="Assigned staff">
                  <input name="owner" defaultValue="Unassigned" />
                </Field>
              ) : (
                <>
                  <Field label="Notes">
                    <textarea name="notes" rows={3} />
                  </Field>
                  <div className="notice">
                    This creates a pending request. External booking is confirmed only after Google
                    Calendar succeeds.
                  </div>
                  {btn(
                    'Check connected calendar slots',
                    async () => {
                      const r = await act({ action: 'slots' }, false);
                      if (r) setModal({ ...modal, slots: r });
                    },
                    false,
                    <CalendarDays size={14} />,
                  )}
                  {modal.slots && (
                    <div className="slot-list">
                      <p>{modal.slots.status}</p>
                      {modal.slots.slots.map((x: Data) => (
                        <p key={x.start}>{when(x.start)}</p>
                      ))}
                    </div>
                  )}
                </>
              )}
              <button className="btn primary" disabled={busy}>
                Save {modal.type === 'task' ? 'task' : 'pending request'}
              </button>
            </form>
          )}
          {modal.type === 'agentForm' &&
            (() => {
              const a = rows('agent_versions').find((x) => x.id === modal.id)!;
              return (
                <form
                  onSubmit={(e) =>
                    formSubmit(
                      e,
                      (d) =>
                        void act({
                          action: 'saveAgent',
                          data: {
                            ...a.data,
                            ...d,
                            keyterms: d.keyterms
                              .split(',')
                              .map((s: string) => s.trim())
                              .filter(Boolean),
                            maxDurationSeconds: Number(d.maxDurationSeconds),
                          },
                        }),
                    )
                  }
                >
                  <div className="form-grid">
                    <Field label="Licensed stock ElevenLabs voice ID">
                      <input name="voiceId" defaultValue={a.data.voiceId} required />
                    </Field>
                    <Field label="TTS model">
                      <select name="voiceModel" defaultValue={a.data.voiceModel}>
                        {[
                          'eleven_flash_v2_5',
                          'eleven_flash_v2',
                          'eleven_turbo_v2_5',
                          'eleven_multilingual_v2',
                        ].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Vapi-supported OpenAI model">
                      <select name="llmModel" defaultValue={a.data.llmModel}>
                        {[
                          'gpt-4.1-mini',
                          'gpt-4.1-nano',
                          'gpt-4.1',
                          'gpt-4o-mini',
                          'gpt-5-mini',
                        ].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Deepgram transcriber model">
                      <select name="sttModel" defaultValue={a.data.sttModel}>
                        <option>nova-3</option>
                        <option>nova-3-general</option>
                      </select>
                    </Field>
                    <Field label="Call duration limit · seconds">
                      <input
                        name="maxDurationSeconds"
                        type="number"
                        min={60}
                        max={1200}
                        defaultValue={a.data.maxDurationSeconds}
                      />
                    </Field>
                    <Field label="Deepgram keyterms · comma separated">
                      <input name="keyterms" defaultValue={a.data.keyterms.join(', ')} />
                    </Field>
                  </div>
                  {[
                    ['coldInstructions', 'Cold prospect instructions'],
                    ['enquiryInstructions', 'Existing enquiry instructions'],
                    ['facts', 'Reviewed service facts'],
                  ].map(([key, label]) => (
                    <Field key={key} label={label}>
                      <textarea rows={5} name={key} defaultValue={a.data[key]} required />
                    </Field>
                  ))}
                  <p className="footnote">
                    Saving is an explicit review of these facts and instructions. No voice cloning.
                    Provider accounts must retain rights to the selected stock voice. New versions
                    do not change pinned campaigns.
                  </p>
                  <button className="btn primary" disabled={busy}>
                    Save reviewed version
                  </button>
                </form>
              );
            })()}
          {modal.type === 'agentView' && (
            <pre>
              {JSON.stringify(rows('agent_versions').find((x) => x.id === modal.id)?.data, null, 2)}
            </pre>
          )}
          {modal.type === 'knowledge' && (
            <>
              <form
                onSubmit={(e) =>
                  formSubmit(e, (d) => void act({ action: 'saveKnowledge', data: d }))
                }
              >
                <Field label="Source title">
                  <input name="title" required />
                </Field>
                <Field label="Service facts / FAQ">
                  <textarea rows={6} name="content" required />
                </Field>
                <Field label="Review status">
                  <select name="status">
                    <option>Draft</option>
                    <option>Approved</option>
                  </select>
                </Field>
                <button className="btn primary" disabled={busy}>
                  Save knowledge source
                </button>
              </form>
              <hr />
              <form
                onSubmit={(e) =>
                  formSubmit(e, (d) => void act({ action: 'ingestWebsite', url: d.url }))
                }
              >
                <Field label="Import website as untrusted draft">
                  <input
                    name="url"
                    type="url"
                    placeholder="https://worldtechnologies.sg/"
                    required
                  />
                </Field>
                <p className="footnote">
                  Public HTTPS only. Redirects, private addresses and responses over 500 KB are
                  rejected. Review the draft before publishing it in an agent version.
                </p>
                <button className="btn" disabled={busy}>
                  Import draft
                </button>
              </form>
            </>
          )}
          {modal.type === 'knowledgeDetail' &&
            (() => {
              const k = rows('knowledge_sources').find((x) => x.id === modal.id)!;
              return (
                <>
                  <Chip>{k.data.status}</Chip>
                  <h3>{k.data.title}</h3>
                  <div className="message-body">{k.data.content}</div>
                  <p className="footnote">
                    An approved library source must be reviewed and included in the service-facts
                    field of a new agent version before it reaches calls.
                  </p>
                  {k.data.status === 'Draft' &&
                    btn(
                      'Approve source',
                      () => void act({ action: 'approveKnowledge', id: k.id }),
                      true,
                      <Check size={15} />,
                      !admin,
                    )}
                </>
              );
            })()}
          {modal.type === 'settingsForm' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) =>
                    void act({
                      action: 'saveSettings',
                      data: {
                        stopOutreach: d.stopOutreach === 'on',
                        smsTwoWay: d.smsTwoWay === 'on',
                        concurrency: Number(d.concurrency),
                        budgetUsd: Number(d.budgetUsd),
                        estimatedMinuteUsd: Number(d.estimatedMinuteUsd),
                        estimatedSmsUsd: Number(d.estimatedSmsUsd),
                        estimatedEmailUsd: Number(d.estimatedEmailUsd),
                        cooldownHours: Number(d.cooldownHours),
                        retentionDays: Number(d.retentionDays),
                        startHour: Number(d.startHour),
                        endHour: Number(d.endHour),
                        exclusionDates: d.exclusionDates
                          .split(',')
                          .map((s: string) => s.trim())
                          .filter(Boolean),
                      },
                    }),
                )
              }
            >
              <label className="check-label">
                <input type="checkbox" name="stopOutreach" defaultChecked={s.stopOutreach} />
                Stop all new outreach
              </label>
              <label className="check-label">
                <input type="checkbox" name="smsTwoWay" defaultChecked={s.smsTwoWay} />
                Provisioned SMS sender supports two-way replies
              </label>
              <div className="form-grid">
                {[
                  ['concurrency', 'Max concurrent calls'],
                  ['budgetUsd', 'Approximate total cap · USD'],
                  ['estimatedMinuteUsd', 'Voice planning rate · USD / min'],
                  ['estimatedSmsUsd', 'SMS planning rate · USD / message'],
                  ['estimatedEmailUsd', 'Email planning rate · USD / message'],
                  ['cooldownHours', 'Contact cooldown · hours'],
                  ['retentionDays', 'Retention target · days'],
                  ['startHour', 'Start hour · SGT'],
                  ['endHour', 'End hour · SGT'],
                ].map(([key, label]) => (
                  <Field key={key} label={label}>
                    <input
                      type="number"
                      name={key}
                      defaultValue={s[key] ?? 0}
                      step={key.includes('Usd') ? '0.001' : '1'}
                      required
                    />
                  </Field>
                ))}
              </div>
              <Field label="Excluded local dates · YYYY-MM-DD, comma separated">
                <input name="exclusionDates" defaultValue={(s.exclusionDates || []).join(', ')} />
              </Field>
              <p className="footnote">
                Retention requires the documented purge command. Review provider deletion results;
                changing this target does not claim remote copies were deleted.
              </p>
              <button className="btn primary" disabled={busy}>
                Save controls
              </button>
            </form>
          )}
          {modal.type === 'callback' && (
            <form
              onSubmit={(e) =>
                formSubmit(
                  e,
                  (d) =>
                    void act({
                      action: 'scheduleCallback',
                      id: modal.id,
                      campaignId: d.campaignId,
                      dueAt: new Date(d.time + ':00+08:00').toISOString(),
                    }),
                )
              }
            >
              <p>
                Use only for a caller-requested callback. Contact suppression and calling windows
                still apply. The requested time overrides unattended-retry cooldowns.
              </p>
              <Field label="Campaign">
                <select name="campaignId">
                  {rows('campaigns')
                    .filter((c) => c.data.status !== 'Archived')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.data.name}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Requested callback · Singapore time">
                <input type="datetime-local" name="time" required />
              </Field>
              <button className="btn primary" disabled={busy}>
                Queue requested callback
              </button>
            </form>
          )}
          {modal.type === 'templates' && (
            <>
              <p>
                Automation sends only approved fixed text for defined outcomes, after explicit
                channel permission and worker checks. Default behavior is draft-only.
              </p>
              {rows('templates').map((t) => (
                <div className="integration-row" key={t.id}>
                  <div>
                    <strong>{t.data.name}</strong>
                    <small>
                      {t.data.channel} ·{' '}
                      {(t.data.outcomes || []).join(', ') || 'No automatic outcomes'} ·{' '}
                      {t.data.automationEnabled ? 'Automation enabled' : 'Draft only'}
                    </small>
                  </div>
                  {btn(
                    'Edit',
                    () => setModal({ type: 'templateForm', id: t.id }),
                    false,
                    undefined,
                    !admin,
                  )}
                </div>
              ))}
              {btn(
                'New approved template',
                () => setModal({ type: 'templateForm' }),
                true,
                <Plus size={15} />,
                !admin,
              )}
            </>
          )}
          {modal.type === 'templateForm' &&
            (() => {
              const t = rows('templates').find((t) => t.id === modal.id)?.data || {};
              return (
                <form
                  onSubmit={(e) =>
                    formSubmit(
                      e,
                      (d) =>
                        void act({
                          action: 'saveTemplate',
                          id: modal.id,
                          data: {
                            name: d.name,
                            channel: d.channel,
                            body: d.body,
                            approved: d.approved === 'on',
                            automationEnabled: d.automationEnabled === 'on',
                            outcomes: ['qualified', 'callback'].filter((x) => d[x] === 'on'),
                          },
                        }),
                    )
                  }
                >
                  <Field label="Template name">
                    <input name="name" defaultValue={t.name} required />
                  </Field>
                  <Field label="Channel">
                    <select name="channel" defaultValue={t.channel || 'email'}>
                      <option value="email">email</option>
                      <option value="sms">sms</option>
                    </select>
                  </Field>
                  <Field label="Approved fixed message text">
                    <textarea name="body" rows={6} defaultValue={t.body} required />
                  </Field>
                  <label className="check-label">
                    <input name="approved" type="checkbox" defaultChecked={t.approved} />I have
                    reviewed and approved this text
                  </label>
                  <label className="check-label">
                    <input
                      name="automationEnabled"
                      type="checkbox"
                      defaultChecked={t.automationEnabled}
                    />
                    Enable automatic sends for permitted contacts
                  </label>
                  <p>Allowed outcomes:</p>
                  {['qualified', 'callback'].map((o) => (
                    <label className="check-label" key={o}>
                      <input
                        name={o}
                        type="checkbox"
                        defaultChecked={(t.outcomes || []).includes(o)}
                      />
                      {o}
                    </label>
                  ))}
                  <button className="btn primary" disabled={busy}>
                    Save template controls
                  </button>
                </form>
              );
            })()}
          {modal.type === 'activate' && (
            <form
              onSubmit={(e) =>
                formSubmit(e, (d) => void act({ action: 'activate', confirmation: d.confirmation }))
              }
            >
              <div className="notice danger">
                This enables actual provider actions in {data.mode} mode. Test mode also enforces
                TEST_ALLOWLIST. Verify caller ID provisioning, contact basis, recording notice,
                budget and provider webhooks first.
              </div>
              <Field label="Type ENABLE RESTRICTED OUTREACH">
                <input name="confirmation" required autoComplete="off" />
              </Field>
              <button className="btn danger" disabled={busy}>
                Activate configured outreach
              </button>
            </form>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button
            className="icon-btn"
            aria-label="Dismiss notification"
            onClick={() => setToast('')}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
