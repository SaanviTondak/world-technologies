# Implementation checkpoints

Branch: `feat/world-technologies-ai-sales`.

## Foundation and usable demo — 2026-12-14

- Next.js 16.5.1 / React 19 application, PostgreSQL schema with tenant RLS, database-backed worker and 22 fictional leads.
- Overview, leads/import/export/detail, campaigns, calls, inbox, tasks/meeting requests, agent versions/knowledge and settings implemented.
- Actual Vapi (ElevenLabs voice), Resend, Twilio SMS and Google Calendar adapters. Live activation is disabled by default. No provider credentials supplied or external outreach performed.
- Local PostgreSQL, application and worker run successfully. Type checks and 20 database/domain tests pass. Browser verification, final lint/build and deployment/setup documentation are still in progress at this checkpoint.
- Next: browser end-to-end flow; failure-path review; retention tooling; provider setup docs; final verification.

Demo startup currently uses three terminals: `npm run db:start`; `npm run setup && npm run dev`; `npm run worker`.
