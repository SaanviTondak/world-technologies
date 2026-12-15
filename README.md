# World Technologies AI Sales Workspace

A working internal Next.js application and separate durable PostgreSQL worker for industrial water-treatment sales. Demo mode runs locally without paid keys. Live/test mode uses Supabase Auth/Postgres, Vapi with ElevenLabs TTS, Resend, Twilio SMS and Google Calendar. No real calls, messages, purchases or deployments were performed during implementation.

## Run the demo

Requires Node.js 22.14+ and npm. Tested on macOS arm64. The embedded PostgreSQL launcher downloads PostgreSQL 17 binaries via npm; its wrapper is published with a beta suffix, so it is a development convenience, not the production database.

```sh
npm ci
npm run db:start
```

Keep that terminal open. In a second terminal:

```sh
npm run setup
npm run dev
```

In a third terminal:

```sh
npm run worker
```

Open **http://127.0.0.1:3000**. No `.env` is needed for the demo. Data persists in ignored `.data/postgres`. The demo is intentionally accessible only with a localhost Host header and binds to loopback. Do not expose it through a public reverse proxy. Stop the worker and app before shutting down the database with Ctrl-C. Rerunning the seed does not overwrite records.

Docker alternative: `docker compose up -d` instead of `npm run db:start`, using the same database URL. Do not run both on port 55432. Full local Supabase alternative: install the Supabase CLI and Docker, run `supabase start`, copy its local DB/Auth values into `.env`, then run `npm run db:migrate`. For demo seeds retain `APP_MODE=demo`. Docker and hosted Supabase were not available for execution in this environment.

## Walk through the complete flow

1. Leads → Import CSV. Use `public/sample-leads.csv`, inspect mappings, validate and import. Every import starts with channel permissions off.
2. Open a lead → Edit details. Review the contact basis; enable voice permission and, for this fictional enquiry, email permission. Save.
3. Campaigns → New campaign → choose **enquiry**, save. In Leads select the contact, add it to the campaign.
4. Review & dry run → inspect eligibility → Start demo campaign. The running worker creates simulated Vapi-shaped events, a labelled transcript, summary, qualification updates, a task and a draft follow-up. Cold and enquiry campaigns have separate pinned instructions.
5. Inbox → open the new draft → approve simulated delivery. Open it again → simulate a customer reply. A staff-review task appears; queued sequences for that contact are cancelled.
6. Meetings & tasks → Request meeting. It remains **Pending request**, including after reload. No calendar booking is implied.

A separate explicit Simulate call action is available on lead detail. Demo simulation bypasses wall-clock calling windows, so the walkthrough works after hours; permission, suppression, cooldown, retry, concurrency and budget checks still run. Demo records use `example.test` and reserved North American fictional telephone numbers; external adapters reject them even if copied into live data.

## Commands

| Command                                                     | Purpose                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `npm run db:start`                                          | Persistent local development PostgreSQL, loopback only                   |
| `npm run db:migrate`                                        | Apply versioned migrations atomically                                    |
| `npm run db:seed`                                           | Seed 22 fictional contacts, histories and two campaign types             |
| `npm run dev`                                               | Local frontend/API                                                       |
| `npm run worker`                                            | Continuous leased-job processor; required for queued actions             |
| `npm run build && npm start`                                | Production build and loopback server                                     |
| `npm run typecheck`, `npm run lint`, `npm run format:check` | Static checks                                                            |
| `npm test`                                                  | Real PostgreSQL integration/domain tests; use a disposable demo database |
| `npm run test:browser`                                      | Chromium UI journey; app and worker must already run                     |
| `npm run workspace:init`                                    | Initialise an empty test/live organisation, activation off               |
| `npm run member:add -- USER_UUID EMAIL sales`               | Add an existing Supabase Auth account to the configured organisation     |
| `npm run retention`                                         | Dry-run expired-content plan; no deletion                                |
| `npm run retention -- --apply`                              | Redact eligible local/demo histories                                     |
| `npm run retention -- --apply --providers`                  | Request supported Vapi/Twilio deletions before local redaction           |

## Test/live account setup

Use a separate Supabase project/database and organisation for each mode. See [INTEGRATIONS.md](INTEGRATIONS.md) for exact provider configuration and public routes.

1. Copy `.env.example` to `.env` (ignored). Set `APP_MODE=test`, a public HTTPS `APP_URL` when hosting, a TLS `DATABASE_URL`, Supabase URL and anon key. Run migrations using the database owner's connection, not a public anon key. In the hosted project disable public Auth signup, invite the initial admin, and obtain that user's UUID.
2. Supply `INITIAL_ADMIN_USER_ID` and `INITIAL_ADMIN_EMAIL` as server environment values, then run `npm run workspace:init`. Put its printed `WORKSPACE_ORG_ID` in **both** app and worker environments. The initial org has no contacts and outreach is stopped. Remove the temporary initial-admin values afterwards.
3. Add provider secrets on the server; never paste them into knowledge, agent instructions or browser fields. Configure `TEST_ALLOWLIST` with only the owner's actual addresses/numbers. No fictional destination can route externally.
4. Sign in at `/login`. Review agent facts and voice; create a reviewed version and use **Publish to Vapi**. This creates saved assistants and does not call anyone. Create a new campaign pinned to that version. Assign the saved enquiry assistant to the provisioned Vapi number for callbacks.
5. Review sender/caller-ID provisioning and webhook authentication, then explicitly activate restricted outreach in Settings with the displayed phrase. Turn off the stop-new-outreach switch. Only now can an authenticated sales/admin operator queue actual allowlisted calls/sends. Start with one concurrent call and a small USD cap.
6. To move to live, initialise a separate `APP_MODE=live` organisation with reviewed records and repeat activation. Never relabel the seeded demo organisation as live. Live mode never falls back to simulation.

Supabase sessions are server-verified access-token cookies (`HttpOnly`, `SameSite=Strict`, `Secure` in production). Accounts must sign in again after the access token expires; automatic refresh and SSO are not implemented. Admin/sales/viewer are enforced in API logic and database RLS. No public signup route exists.

## Deployment of both processes

No deployment was performed. Use Node 22.14+ with a persistent managed Supabase database, HTTPS ingress and an application process manager/container platform. Install with `npm ci`; build with `npm run build`. Start the web process using `npx next start --hostname 0.0.0.0 --port 3000` **only behind your HTTPS ingress**, and independently run `npm run worker` with restart-on-failure. The documented `npm start` binds locally by default. The worker requires `tsx` at runtime, so install dev dependencies or package it separately; do not use `npm ci --omit=dev` for this deployment layout.

Give both processes the same mode, org, URL and provider configuration. Run migrations once before starting them. Use Supabase's direct or session-pooler connection with TLS; this implementation uses transactions/advisory locks and is not tested against transaction-pooler restrictions. Keep service/database credentials off the browser. Restrict database ingress, sanitise forwarded-IP headers at your trusted reverse proxy, and rotate provider webhook credentials through the provider dashboards. Set platform timeouts above the bounded provider operations. The app uses one server-held org lock around final dispatch; a pending stop request takes effect as soon as a dispatch already in progress completes.

Schedule `npm run retention` for review, then an approved apply invocation in your operations scheduler. The app's timers only poll persistent work; they never hold the scheduled job itself in memory. Database backups and restore drills are an operator responsibility.

## Retention and erasure

Settings controls a history-retention target; it does not silently purge. The retention command reports each record's result. Supported Vapi call and Twilio message deletion requests must succeed before their local histories and associated audit snapshots are redacted. Acceptance of a provider deletion request does not certify removal from vendor backups/billing systems. Resend email copies require a manual provider retention/deletion procedure; these are reported **blocked** and are not falsely marked deleted. Supabase Storage is private and provisioned when available; the app does not automatically copy call audio into it.

Active contact records and minimal destination-based suppression records are retained until an admin reviews a complete contact-erasure request. Use `npm run contact:erase -- CONTACT_UUID` for a scoped dry-run, then `--apply` to suppress pending outreach and erase local records when provider steps are resolved. Live histories additionally require `--providers`; the command requests supported Vapi call, Twilio message and internal Google event deletions. An unresolved step blocks local erasure and is audited. For Resend copies the operator must complete the provider procedure first; `--email-copies-reviewed` explicitly attests that manual step and does not claim an API deletion. Active/ambiguous calls must finish or reconcile before erasure. The final report distinguishes local erasure, accepted provider requests and unverified vendor backup retention. A minimal destination suppression remains detached from the erased contact, so reimport cannot silently restore eligibility. Never remove a suppression merely to make a record eligible again.

## Deliberate limits

- Real authenticated provider requests are implemented, but account provisioning, real speech quality, delivery, Singapore inventory, hosted Supabase and real calendar writes have **not** been validated with credentials.
- Calendar bookings are internal Google Calendar events without customer invitations. Customer invitation email is a separate reviewed follow-up. Free/busy checks and deterministic event IDs prevent this worker's duplicates; Google provides no atomic free/busy-and-insert across external writers. A dedicated sales calendar is recommended.
- Human handoff creates callback tasks; live call transfer and an active-call hangup control are not implemented. Pausing never secretly hangs up a call.
- No existing business-mailbox sync, attachments or purchased contact data. Public-web prospect discovery is available under an explicit standing policy; see PROSPECT_DISCOVERY.md. Plain-text emails are rendered as text; inbound HTML-only emails show an honest unavailable-body notice. Shared/unknown inbound SMS identities are held for manual review in Twilio rather than attached to an arbitrary person.
- The small-team snapshot API currently returns up to 5,000 records per entity and 100 recent jobs; leads paginate within that snapshot. Larger datasets need server-side search/pagination/aggregates before exceeding that limit.
- Latency is explicitly unavailable. No fabricated opens, reads, recordings, delivery, booking success, guarantees or certification claims.

See [ARCHITECTURE.md](ARCHITECTURE.md), [INTEGRATIONS.md](INTEGRATIONS.md), [TESTING.md](TESTING.md) and [CHECKPOINTS.md](CHECKPOINTS.md).

## Agent desk: delegate the routine workflow

The default screen now supports a standing sales objective. It admits reviewed source batches or authenticated website enquiries, creates cold/enquiry queues and records automatically, and manages routine calls, requested follow-ups and callbacks. Humans receive engineering/unclear-request handoffs and operational exceptions. Use **Run agent demonstration** to see the workflow complete without manually creating leads or campaigns. See [AGENTIC_WORKFLOW.md](AGENTIC_WORKFLOW.md) for setup, source intake and the exact autonomy boundaries. This supersedes the earlier manual walkthrough as the primary operating model; the manual views remain available for inspection and override.

## Automatic prospect discovery — 15 December 2026

The owner has authorised public-web scraping, replacing the original CSV-only sourcing restriction. **Agent desk → Discovery rules** now supports recurring Brave searches and bounded public business-website/directory crawling, source evidence, deduplication, review-first or automatic phone-basis admission, and handoff into the cold calling agent. Seed crawling needs no search key; web search needs `BRAVE_SEARCH_API_KEY`. Demo uses fictional included pages and never fetches real prospects. See [PROSPECT_DISCOVERY.md](PROSPECT_DISCOVERY.md) for configuration, costs, controls and limits.
