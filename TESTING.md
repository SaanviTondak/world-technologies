# Verification

Executed on 14 December 2026, macOS arm64, Node 22.14.0, local PostgreSQL 17.12, Chromium through Playwright. No paid provider credentials were used. No real calls, email, SMS, bookings, number purchases or deployments occurred.

## Executed checks

- Migrations 001–004 applied; 22-contact seed runs and persists, and a second invocation does not overwrite existing records.
- `npm run typecheck` and `npm run lint` pass.
- `npm test`: **35 passing** PostgreSQL/domain/provider contract tests.
- `npm run test:browser`: **3 passing** Chromium tests. Screenshots inspected at 1440 px desktop and 390 px mobile; mobile page has no horizontal document overflow. The table itself scrolls horizontally where needed.
- `npm run build`: production build passes. All three browser tests also pass against `npm start`, including the complete journey and reload persistence.
- `npm run retention`: dry-run succeeds without external actions.
- Contact-erasure CLI smoke: created a temporary fictional contact through the API, reviewed the dry-run, applied local erasure, checked suppression/audit/cascade behavior and verified absence after reload. No provider copies existed for that fixture.
- Public website ingestion tested against World Technologies: bounded HTTPS import returned inert draft text. Private/protocol SSRF rejections are tested without external requests.
- `npm audit`: zero known vulnerabilities at the verified locked versions. This is a point-in-time dependency check, not a security certification.

## What the tests exercise

`tests/domain.test.ts` uses actual Postgres transactions and RLS, not a mock database:

- Cross-organisation list/get/export inputs, viewer writes, sales/admin configuration restrictions.
- Singapore number parsing, CSV mapping/row errors, conservative person deduplication, formula-safe exports.
- Singapore weekend, closing-hour and excluded-date scheduling; cross-campaign cooldown and permission eligibility.
- Vapi/Twilio authentication failure, duplicate/out-of-order call events, terminal-state protection and late analysis.
- Strict server-bound agent tools, idempotent suppression, cancelled jobs, inbound reply/opt-out behavior.
- One-way SMS limitations and pending meeting requests with missing calendar configuration.
- Expired leases stay ambiguous, paused jobs defer, concurrency limits hold and insufficient budget prevents preparation.
- Authenticated webhook receipt and domain effects commit atomically under the server-owned organisation.

`tests/providers.test.ts` uses **HTTP fixtures with external network disabled** for the actual installed SDKs/adapters:

- Saved Vapi assistant payload, ElevenLabs/Deepgram configuration, credential reference and outbound call schema.
- Resend idempotency header/reply route and rejected signature.
- Twilio form fields, independent sender, callback URL and alternative opt-out text.
- Calendar conflict with no insert and recovery of an already accepted deterministic event ID.
- An ambiguous Vapi gateway response preserves the call identity and spend reservation and refuses a second paid call.
- Approved template outcome/permission gating and once-only post-call effects.
- Retention redaction removes derived audit content.
- Private recording retrieval renews signed redirects rather than caching expired storage URLs.
- Definitive email rejection becomes failed; an explicit safe retry sends once and preserves one usage record.

`tests/browser/workspace.spec.ts` covers every navigation section, responsive navigation, cross-origin mutation rejection, disabled public webhooks in demo, and:

**CSV import → review permissions → create enquiry campaign → add lead → dry run → simulated call → summary/transcript → approve draft → simulated reply → staff task → pending meeting request → reload persistence.**

The worker simulation produces the same event shapes and enters the same call/analysis logic as the authenticated provider handler. All rendered call/delivery/recording/meeting states remain honestly labelled.

## Reproduce

Use a disposable **demo database**, because integration tests create and remove fixture tenants and exercise the global job claimer. Stop other workers while running unit/integration tests. Do not point these tests at a production database.

```sh
npm ci
npm run db:start
# In another terminal:
npm run setup
npm run format:check
npm run typecheck
npm run lint
npm test
npm run build
```

For browser verification, start `npm run dev` (or `npm start` after a build) and `npm run worker`, install Chromium with `npx playwright install chromium`, then `npm run test:browser`. Each UI run creates uniquely named fictional demo records; those histories intentionally remain available for review. Do not run multiple browser suites against the same output directory concurrently.

## Account checks still required

Docker/full local Supabase and hosted Supabase Auth/Storage were not executable here because Docker and provider accounts were unavailable. RLS was tested on real PostgreSQL, and Supabase-specific private Storage provisioning is conditional on that schema existing.

Owner-authorised restricted testing is still required for real carrier/number inventory, domestic Singapore caller ID, provider webhook delivery and credentials, stock-voice licensing/availability, account model availability, real email DNS/receiving, sender registration/replies, Google OAuth and calendar writes/deletions, remote retention, and speech quality with Singapore speakers and factory noise. Test no-answer, voicemail, interruptions, spelling, immediate opt-outs, slow tools and provider outages on owned destinations before considering live prospects. No such tests were performed or represented as successful.

No external calendar can provide this application an atomic lock against unrelated calendar writers. No test claims that vendor backups were purged or that the application certifies legal compliance. Active call transfer, automatic session refresh and existing mailbox sync remain outside the implemented feature set.

## Agent-owned workflow verification — 15 December 2026

The update adds `tests/autopilot.test.ts`: 15 database/integration tests cover automatic lead-to-queue routing, cold/enquiry separation, unattended call and permitted follow-up completion without staff tasks, engineering handoff, routine replies, opt-outs, pause/resume, manual ownership, callback scheduling, decision/event deduplication, batch admission, authenticated source-scoped enquiry intake, and email-only enquiry response. Combined suite: **50 passing**. Browser coverage now includes the agent-desk demonstration, with a routine contact completed through follow-up automatically and only the engineering contact handed to a human. Source intake has not been connected to the real company website, and all paid provider actions remain untested with real credentials.

## Automatic prospect discovery verification — 15 December 2026

`tests/discovery.test.ts` adds 20 tests; the combined suite has **70 passing tests**. Coverage includes fictional website → extracted prospect → reviewed-basis lead → cold call → requested follow-up; review-first mode; duplicate/domain and shared-endpoint handling; immediate suppression and global stop; pause/stale-policy jobs; page/admission caps; cross-tenant and role restrictions; extraction evidence and exclusion of named email/script instructions; private URL/robots/redirect/response-size handling; actual Brave HTTP schema via network-isolated fixtures; empty robots-cache reuse; USD budget rejection before dispatch; ambiguous search acceptance and restart protection; and expired candidate evidence handling.

All **five browser tests** pass against a production build, including the new discovery controls and end-to-end demonstration, pause persistence and mobile layout. Formatting, lint, TypeScript and production build pass. The public crawler and Brave adapter were verified with fixtures, not a credentialed account search or an actual prospect crawl. No real call, email, SMS, booking, purchase or public deployment occurred.

## Browser voice test verification — 16 December 2026

`tests/voice-test.test.ts` adds 6 tests (76 total passing): documented JWT claims/signature and 1-hour cap; session creation without a phone number, persona never eligible, one active session; admin/test-mode/published-assistant/strict-input requirements; webhook binding via the fetched provider copy with tool effects, suppression and end-of-call persistence; refusal for wrong assistant, unknown/expired/missing session, non-web call, spoofed webhook body and a second call claiming a bound session; trimmed `serverMessages`. `npm test` no longer loads `.env`, and every suite refuses a non-local `DATABASE_URL`. Five browser tests, TypeScript, lint, formatting and production build pass; `/voice-test` response headers were checked. No real Vapi request, call or charge occurred.
