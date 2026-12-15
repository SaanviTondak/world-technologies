# Architecture and implementation decisions

One Next.js App Router application, one Node.js worker, one PostgreSQL database. TypeScript, Tailwind CSS, accessible native dialogs/labels, Zod validation. Supabase supplies hosted Postgres, Auth and a private Storage bucket; a real embedded development PostgreSQL instance keeps the demo free of Docker/provider dependencies. No SQLite or in-memory replacement changes domain behavior.

```mermaid
flowchart LR
  UI[Authenticated workspace] --> API[Next.js API]
  API --> DB[(Postgres + tenant RLS)]
  DB --> W[Leased worker]
  W --> V[Vapi saved assistant]
  V <--> C[Provisioned carrier]
  V <--> E[ElevenLabs TTS]
  V <--> S[Deepgram STT]
  V <--> L[Configured LLM]
  V --> H[Authenticated events + scoped tools]
  H --> DB
  W --> M[Resend / Twilio SMS / Google Calendar]
  M --> H
```

## Boundaries

- `lib/domain.ts`: eligibility, imports, suppression, call state/analysis, preferences, drafts/templates and operator actions. Simulated and real call events enter `applyCallEvent`.
- `lib/providers.ts`: external adapters. Paid create operations disable automatic retries. Email content is plain text. Business tool calls never carry realtime audio.
- `worker/processor.ts`: Postgres job claims with `FOR UPDATE SKIP LOCKED`, five-minute leases, final checks, committed call identities/reservations, dispatch, results and reconciliation. Polling is incidental; schedules/leases survive process restarts.
- `lib/webhooks.ts`: authenticated provider input → persisted call binding → validated business logic → atomic receipt/result commit. Receipt event keys and tool-call IDs are unique. No trust in model-selected record IDs.
- `lib/auth.ts`: verified Supabase user → server-owned configured org membership. Browser input cannot choose the org or role. Demo bypass is isolated to loopback/fictional data.
- `lib/ingestion.ts`: HTTPS-only, credential/port limits, DNS-address classification, pinned public DNS result, no redirects, seven-second timeout, response size/type limits, inert text extraction. Imported content never becomes application instructions.

## Data and access

Migrations create separate tenant-scoped companies, contacts, campaigns/memberships, agent versions, knowledge, calls/events, threads/messages, templates, tasks, meetings, preferences, suppressions, jobs, usage and audit tables. Rich changing provider/extraction/config payloads use JSONB; common org/contact/time/provider keys are indexed. UUID foreign keys enforce contact ownership inside the tenant. JSON campaign/version/message references are validated through scoped server lookups rather than cross-tenant global lookups. This deliberately trades exhaustive SQL JSON constraints for a small, readable validated service layer.

RLS requires the `workspace_app` database role and transaction-local verified context. The server establishes `app.org_id`, `app.user_id`, `app.role` inside each transaction. Tables are not accessible to public browser roles. Viewer is read-only; sales manages leads/campaigns/messages/tasks; admin additionally controls agent/knowledge/templates, integration activation/settings and memberships. Privileged migration/worker bootstrap, membership administration and retention commands require protected server/database credentials. Browser clients never receive those credentials or direct SQL access.

Sessions use server-verified short-lived Supabase access tokens in HttpOnly cookies. API mutations validate exact Origin; sensitive endpoints use a Postgres minute-bucket limiter. The ingress must sanitise forwarded-IP values for login throttling. Output rendering uses React text escaping; imported HTML is not rendered. CSV export prefixes formula-triggering values, including phones beginning `+`. Upload parsing is bounded and never grants channel permission from imported strings.

Transcripts are tenant-scoped database content; recordings require authenticated access through `/api/recordings/:id`. That endpoint resolves current provider availability and logs access, and never trusts an arbitrary caller-supplied media URL. No public recording bucket, provider secret or raw webhook body is returned in a workspace snapshot. Calls are not recorded by default.

## Scheduling, races and ambiguous actions

UTC timestamps are stored in `timestamptz`; calling windows and excluded dates are evaluated in `Asia/Singapore` by default. End boundary is exclusive. Requested callback scheduling is explicitly classified and can bypass unattended-retry cooldown/attempt limits, but not suppression or calling windows. Model requests create human callback tasks unless an operator schedules the call.

Organisation advisory locks serialize final dispatch, budget/campaign checks, consent/suppression mutations and calendar writes. Concurrency defaults to one. Call identities and usage reservations commit before paid dispatch, allowing a webhook to match the server-generated call name after a crash. Maximum-duration reserves are approximate and stay held on uncertain acceptance. Provider-reported cost is separate from estimates. A queued campaign pause defers future calls; an archive excludes execution. Stopping new work never ends an already accepted call.

Terminal ended state never returns to ringing. Analysis may arrive later and applies once independently of call completion. Retries are bounded, delayed and restricted to known unattended non-contact outcomes; unknown is not a successful contact and does not automatically create another paid call. Call cooldown spans campaigns. Replies cancel queued outreach and create a review task; opt-outs immediately persist suppression and cancel affected work through a server tool.

Expired leases become ambiguous, not queued. Vapi reconciliation uses a stable provider ID or server-generated call name; known ended calls restore final processing. Twilio sends with unknown acceptance require manual provider review. Settings exposes a read-only Reconcile action for ambiguous Vapi calls and calendar writes; it never creates another external action. Google event IDs are deterministic and free/busy is rechecked, but external calendar writers cannot be locked atomically by this app. Customer invites are separate reviewed messages. Job retry UI refuses ambiguous/prepared paid calls.

## Deliberate operating model

The app is designed for a small team: capped snapshots and simple client table pagination rather than a reporting warehouse. Provider readiness means required values are present, not that a carrier or DNS record has been provisioned successfully. Drafts are default; approved fixed templates may automate only explicitly selected outcomes and permitted channels. Demo and live are never interchangeable; each organisation has a mode checked by the worker.

See README limitations for account-unverified behavior and retention's manual provider-copy boundaries. The workspace is a usable implementation with conservative failure behavior, not a certification or a claim that infrastructure outside this repository has been provisioned.

## Autonomous orchestration update — 15 December 2026

`lib/autopilot.ts` adds a standing, versioned policy and an event-driven supervisor. `agent_cases` persists ownership/state; `agent_decisions` records bounded action reasons with unique event keys. Contact creation, post-call extraction, replies and callback tools enqueue persistent `supervise` jobs. The supervisor creates its own cold/enquiry campaign records, queues eligible calls, routes approved fixed responses and creates handoffs only for unsupported/unclear work. `autopilotGuard` checks policy version, pause and human ownership again at dispatch. This is bounded action selection using AI call extraction and explicit reply rules, not an unrestricted model with database/admin access. A source-scoped Bearer intake route can create first-party enquiry contacts without manual CRM entry. No actual external source has been connected automatically.

## Prospect discovery

`lib/discovery.ts` implements an org-scoped standing discovery policy, persistent run/page/search jobs and conservative candidate admission; `lib/discovery-web.ts` isolates public web extraction and the documented Brave contract. Network reads occur outside database transactions. Short transactions reserve search estimates, claim host cooldowns and persist results plus downstream supervisor events. Contacts inherit source evidence and a separately reviewed business phone basis, never inferred email/SMS permission. Migration 006 adds prospects, discovery runs and persistent robots/host cooldowns with RLS and deduplication constraints. No additional service or audio runtime is introduced.
