'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Mic, PhoneOff, ArrowLeft, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { Chip } from './ui';

type Options = {
  mode: string;
  error?: string;
  readiness?: { ready: boolean; missing: string[] };
  canStart?: boolean;
  versions?: { id: string; version: string; types: ('cold' | 'enquiry')[] }[];
};
type Result = {
  status?: string;
  bound: boolean;
  finalized: boolean;
  summary: string | null;
  outcome: string | null;
  endedReason: string | null;
  durationSeconds: number | null;
  providerCostUsd: number | null;
  transcript: { role: string; text: string }[];
  contact: Record<string, string | boolean | undefined>;
  tools: { name: string; result: unknown }[];
  tasks: { title: string; dueAt: string; status: string }[];
  meetings: { start: string; status: string }[];
  suppressed: boolean;
};
type Line = { role: string; text: string };
type VapiClient = {
  on: (event: string, fn: (payload: never) => void) => void;
  start: (assistantId: string, overrides: object) => Promise<{ id?: string } | null>;
  stop: () => Promise<void>;
};
type Phase = 'idle' | 'connecting' | 'live' | 'processing' | 'done';

const sgt = (iso: string) =>
  new Date(iso).toLocaleString('en-SG', {
    timeZone: 'Asia/Singapore',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

export default function VoiceTest() {
  const router = useRouter();
  const [options, setOptions] = useState<Options | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const vapiRef = useRef<VapiClient | null>(null);

  useEffect(() => {
    fetch('/api/voice-test', { cache: 'no-store' })
      .then(async (r) => {
        if (r.status === 401) return router.push('/login');
        setOptions(await r.json());
      })
      .catch(() => setOptions({ mode: 'unknown', error: 'Unable to load voice test settings' }));
  }, [router]);

  const poll = useCallback(async (id: string) => {
    for (let i = 0; i < 45; i++) {
      const r = await fetch(`/api/voice-test?session=${id}`, { cache: 'no-store' });
      if (r.ok) {
        const d: Result = await r.json();
        setResult(d);
        if (d.finalized) return setPhase('done');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    setPhase('done');
  }, []);

  async function start(form: FormData) {
    setError('');
    setLines([]);
    setResult(null);
    setPhase('connecting');
    try {
      const r = await fetch('/api/voice-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(form)),
      });
      const session = await r.json();
      if (!r.ok) throw new Error(session.error);
      setSessionId(session.sessionId);
      const { default: Vapi } = await import('@vapi-ai/web');
      const vapi = new Vapi(session.token) as unknown as VapiClient;
      vapiRef.current = vapi;
      vapi.on('call-start', () => setPhase('live'));
      vapi.on('call-end', () => {
        vapiRef.current = null;
        setPhase('processing');
        void poll(session.sessionId);
      });
      vapi.on('error', (e: never) => {
        const err = e as { error?: { message?: string }; message?: string };
        setError(err?.error?.message || err?.message || 'Voice connection error');
      });
      vapi.on('message', (m: never) => {
        const msg = m as {
          type?: string;
          transcriptType?: string;
          role?: string;
          transcript?: string;
        };
        if (msg.type === 'transcript' && msg.transcriptType === 'final' && msg.transcript)
          setLines((prev) => [...prev, { role: msg.role || 'unknown', text: msg.transcript! }]);
      });
      await vapi.start(session.assistantId, { variableValues: session.variableValues });
    } catch (e) {
      vapiRef.current = null;
      setPhase('idle');
      setError(e instanceof Error ? e.message : 'Unable to start browser test');
    }
  }

  if (!options)
    return (
      <main className="voice-test">
        <p>Loading…</p>
      </main>
    );

  const blocked =
    options.mode !== 'test'
      ? 'Browser voice tests run only in the separate test workspace (APP_MODE=test). Demo mode never contacts Vapi.'
      : options.error ||
        (!options.readiness?.ready
          ? `Server setup required: ${options.readiness?.missing.join(', ')}`
          : !options.canStart
            ? 'Only workspace admins can start browser voice tests.'
            : !options.versions?.length
              ? 'Publish an agent version to Vapi first (Agent → Publish to Vapi).'
              : '');

  return (
    <main className="voice-test">
      <Link className="btn" href="/">
        <ArrowLeft size={15} /> Back to workspace
      </Link>
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h1>Browser voice test</h1>
            <p>
              A real conversation with the published Vapi assistant through your microphone. It uses
              the same voice, model and tools as a phone call, but no phone number. Vapi usage
              charges apply (USD).
            </p>
          </div>
        </div>
        {blocked ? (
          <p className="notice">{blocked}</p>
        ) : phase === 'idle' ? (
          <form
            className="voice-test-form"
            onSubmit={(e) => {
              e.preventDefault();
              void start(new FormData(e.currentTarget));
            }}
          >
            <label className="field">
              <span>Agent version</span>
              <select name="agentVersionId" required>
                {options.versions!.map((v) => (
                  <option key={v.id} value={v.id}>
                    Version {v.version}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Call type</span>
              <select name="type" defaultValue="cold">
                <option value="cold">Cold prospect</option>
                <option value="enquiry">Existing enquiry</option>
              </select>
            </label>
            <label className="field">
              <span>Persona company (you role-play this)</span>
              <input
                name="company"
                required
                maxLength={200}
                defaultValue="Example Precision Pte Ltd"
              />
            </label>
            <label className="field">
              <span>Persona name</span>
              <input name="name" required maxLength={200} defaultValue="Facilities manager" />
            </label>
            <label className="field">
              <span>Service of interest (optional)</span>
              <input name="service" maxLength={200} placeholder="e.g. RO maintenance" />
            </label>
            <label className="field">
              <span>Enquiry text the agent sees (optional)</span>
              <textarea
                name="request"
                maxLength={2000}
                rows={3}
                placeholder="e.g. RO membranes fouling every few weeks"
              />
            </label>
            <p className="footnote">
              Creates a role-play contact marked as a voice test. It is never dialled, emailed or
              messaged. Your browser will ask for microphone permission.
            </p>
            <button className="btn primary">
              <Mic size={15} /> Start test call
            </button>
          </form>
        ) : (
          <div className="inline wrap">
            <Chip>
              {phase === 'connecting'
                ? 'Connecting'
                : phase === 'live'
                  ? 'Live'
                  : phase === 'processing'
                    ? 'Waiting for call report'
                    : 'Finished'}
            </Chip>
            {(phase === 'connecting' || phase === 'live') && (
              <button className="btn danger" onClick={() => void vapiRef.current?.stop()}>
                <PhoneOff size={15} /> End call
              </button>
            )}
            {phase === 'done' && (
              <button className="btn" onClick={() => setPhase('idle')}>
                <RotateCcw size={15} /> New test
              </button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="error-box">
            {error}
          </p>
        )}
      </section>

      {lines.length > 0 && (
        <section className="panel">
          <h2>Live transcript</h2>
          <ol className="voice-transcript">
            {lines.map((l, i) => (
              <li key={i} className={l.role}>
                <strong>{l.role === 'assistant' ? 'Agent' : 'You'}</strong> {l.text}
              </li>
            ))}
          </ol>
        </section>
      )}

      {result && sessionId && (
        <section className="panel">
          <h2>What the app recorded</h2>
          {!result.bound && (
            <p className="notice danger">
              The app has not received any events for this call yet. If this persists, check
              APP_URL, the tunnel and the Vapi webhook credential.
            </p>
          )}
          <dl className="voice-result">
            <dt>Status</dt>
            <dd>{result.status || 'unknown'}</dd>
            <dt>Outcome</dt>
            <dd>{result.outcome || (result.finalized ? 'Not extracted' : 'Pending')}</dd>
            <dt>Ended reason</dt>
            <dd>{result.endedReason || '—'}</dd>
            <dt>Duration</dt>
            <dd>
              {result.durationSeconds != null ? `${Math.round(result.durationSeconds)} s` : '—'}
            </dd>
            <dt>Provider cost</dt>
            <dd>
              {result.providerCostUsd != null ? `USD ${result.providerCostUsd.toFixed(3)}` : '—'}
            </dd>
            <dt>Summary</dt>
            <dd>{result.summary || '—'}</dd>
            <dt>Opt-out recorded</dt>
            <dd>
              {result.suppressed || result.contact.suppressed ? 'Yes, contact suppressed' : 'No'}
            </dd>
            <dt>Follow-up permissions</dt>
            <dd>
              Email {result.contact.emailPermission ? 'yes' : 'no'} · SMS{' '}
              {result.contact.smsPermission ? 'yes' : 'no'} · Phone{' '}
              {result.contact.voicePermission ? 'yes' : 'no'}
            </dd>
            <dt>Qualification</dt>
            <dd>
              {(['service', 'equipment', 'painPoints', 'timeline', 'role', 'budget'] as const)
                .filter((k) => result.contact[k])
                .map((k) => `${k}: ${result.contact[k]}`)
                .join(' · ') || '—'}
            </dd>
          </dl>
          <h3>Agent actions during the call</h3>
          {result.tools.length ? (
            <ul>
              {result.tools.map((t, i) => (
                <li key={i}>
                  <code>{t.name}</code> → {JSON.stringify(t.result)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="footnote">None.</p>
          )}
          <h3>Tasks and handoffs</h3>
          {result.tasks.length || result.meetings.length ? (
            <ul>
              {result.tasks.map((t, i) => (
                <li key={i}>
                  {t.title} · due {t.dueAt ? sgt(t.dueAt) : '—'} SGT · {t.status}
                </li>
              ))}
              {result.meetings.map((m, i) => (
                <li key={`m${i}`}>
                  Meeting request {sgt(m.start)} SGT · {m.status}
                </li>
              ))}
            </ul>
          ) : (
            <p className="footnote">None.</p>
          )}
          {result.transcript.length > 0 && (
            <>
              <h3>Stored transcript</h3>
              <ol className="voice-transcript">
                {result.transcript.map((l, i) => (
                  <li key={i} className={l.role}>
                    <strong>{l.role === 'assistant' ? 'Agent' : 'You'}</strong> {l.text}
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}
    </main>
  );
}
