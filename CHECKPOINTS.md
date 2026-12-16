# Implementation checkpoints

Branch: `feat/world-technologies-ai-sales`.

## Foundation and usable demo — 2026-12-14

- Next.js 16.5.1 / React 19 application, PostgreSQL schema with tenant RLS, database-backed worker and 22 fictional leads.
- Overview, leads/import/export/detail, campaigns, calls, inbox, tasks/meeting requests, agent versions/knowledge and settings implemented.
- Actual Vapi (ElevenLabs voice), Resend, Twilio SMS and Google Calendar adapters. Live activation is disabled by default. No provider credentials supplied or external outreach performed.
- Local PostgreSQL, application and worker run successfully. Type checks and 20 database/domain tests pass. Browser verification, final lint/build and deployment/setup documentation are still in progress at this checkpoint.
- Next: browser end-to-end flow; failure-path review; retention tooling; provider setup docs; final verification.

Demo startup currently uses three terminals: `npm run db:start`; `npm run setup && npm run dev`; `npm run worker`.

## Provider hardening and release verification — 2026-12-14

- Actual SDK HTTP contracts verified with network-isolated fixtures: Vapi saved assistant/call and private artifact redirect, Resend send/idempotency/receiving route, Twilio SMS, Google free/busy and deterministic booking recovery.
- Durable preparation/reservations survive ambiguous call acceptance; expired jobs never trigger blind paid retries. Added bounded retry scheduling, explicit requested callbacks, permission-gated approved template automation, truthful failures and safe cancellation and read-only operator reconciliation for calls/calendar.
- Added admin-only configuration policies, private Supabase Storage provisioning, setup/member commands, retention and scoped erasure tooling, pinned packages, Docker/Supabase examples and CI workflow.
- Fixed navigation/form accessibility and inspected desktop/mobile screenshots. Entire frontend demo flow passes on both development and production servers.
- Final checks: 35 unit/database/provider tests; 3 browser tests; formatting; lint; type generation/typecheck; production build; npm audit (zero vulnerabilities). Also verified public website draft ingestion, retention dry-run and fictional-contact erasure CLI. Build emits a harmless warning about an unrelated lockfile outside this repository; it is ignored by Next.js.
- README, ARCHITECTURE, INTEGRATIONS and TESTING describe operation and limits. Docker/hosted Supabase and credentialed account tests remain unexecuted. No real outreach, booking, purchase or public deployment occurred.
- Owner next steps: separate Supabase test project and invited admin; initialise org; provision carrier/number and SMS sender; configure Vapi credential, Resend DNS/receiving and Google OAuth; publish reviewed saved assistants; populate owner-only allowlist; explicitly activate restricted outreach. See INTEGRATIONS.md before any account test.

The feature branch and `git log` are the source of truth for checkpoint commit IDs. Local database, screenshots, logs, generated histories and secrets are excluded from Git.

## Agent-owned outreach orchestration — 2026-12-15

- Added a standing objective/policy, automatic cold/enquiry queue creation, source admission, per-contact agent ownership and persisted decision reasons. Supervisor consumes AI call extraction through durable jobs and uses bounded server rules to choose actions.
- Routine requested information, acknowledgements, declines and explicit-time callbacks can proceed without per-contact staff tasks. Engineering/unclear requests hand off with context. Pause, takeover, consent, source scope and provider activation remain server-enforced.
- Added authenticated source-bound enquiry intake with permission evidence and event deduplication. No scraping or purchased contact discovery; sources remain supplied by the business.
- Migration 005 applied; 47 unit/database/provider tests pass. Type checks and lint pass. New agent-desk frontend/browser verification and final documentation are in progress at this checkpoint. No real external actions performed.

## Agent desk and autonomous journey verified — 2026-12-15

- Agent desk is the default screen: standing objective/limits, source-batch admission, agent-owned work, decision reasons and an exceptions/handoff queue. Manual CRM/campaign screens remain overrides.
- Added a one-click demo showing automatic queue creation, calling, captured follow-up permission and simulated delivery with no staff task for the routine contact; only the engineering contact receives a handoff. Email-only enquiries can receive a permitted written response without assuming phone permission.
- Documentation explains the secured first-party intake connector, permission evidence, bounded reply rules and remaining source/provider setup. No external website connector or prospect scraper was deployed.
- Checks: 50 unit/database/provider tests, four browser tests (including the new agent journey), TypeScript, lint and production build pass. No real calls/messages/bookings or public deployment were performed.

## Automatic prospect discovery backend — 2026-12-15

- Owner explicitly authorised scraper-based prospect discovery, superseding the original CSV-only restriction. Implemented optional Brave search and DNS-pinned public HTML crawling, persistent run/page/search jobs, robots handling/cooldowns, source evidence, candidate deduplication and review-first/automatic admission to the cold-outreach agent.
- Source admission preserves channel-specific permissions, suppression, contact collision review, operator basis and existing calling activation gates. Search costs are estimated/reserved in USD; uncertain acceptance is never blindly retried. Candidate evidence retention and tenant/role boundaries are covered.
- Migration 006 applied. All 68 unit/database/provider tests, TypeScript and lint pass. New discovery controls and browser demonstration are implemented locally; browser verification and final production build are the next milestone.
- No real search account request, prospect crawl, outreach, purchase or public deployment occurred. Optional dependency: BRAVE_SEARCH_API_KEY for query-based discovery. Canonical seed-site crawling needs no search subscription. PROSPECT_DISCOVERY.md records configuration and limitations.

## Discovery controls and end-to-end verification — 2026-12-15

- Agent desk includes industry/search/seed/directory rules, cadence and caps, review-first/automatic admission, source evidence, run estimates/issues, manual exclusion/admission, provider-acceptance review and separate discovery pause controls. Added fictional discovery demonstration through the actual parser and downstream calling workflow.
- All 70 unit/database/provider tests and five production-browser tests pass; desktop/mobile screenshots inspected. TypeScript, lint, formatting and production build pass. Local app/worker use demo mode. Real search key/account, reviewed source URLs/queries and operator basis are account/configuration dependencies; voice activation remains separate.
- No real prospect crawl/search, outreach, service purchase or public deployment occurred. Resume from PROSPECT_DISCOVERY.md for setup and known crawler limits. Git log/upstream record checkpoint identities; no secrets or prospect data are committed.

## Browser voice test without a carrier — 2026-12-16

- Added admin-only `/voice-test`: real Vapi web call (ElevenLabs/Deepgram/LLM/tools) bound to a server-created, never-contactable persona via a restricted public JWT and provider-verified webhook binding. Browser voice readiness is separate from phone outbound readiness.
- Webhook hot path: indexed call/tool lookups; per-utterance transcript webhooks removed (republish assistants). Test runs no longer read `.env` and refuse non-local databases.
- 76 tests, five browser tests, TypeScript, lint, formatting and build pass. Real-account verification pending owner setup (Supabase test project, Vapi credential, tunnel). Carrier remains parked.
