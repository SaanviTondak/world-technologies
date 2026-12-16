# Provider contracts and activation

Implementation/reference check: **14 December 2026 (Asia/Singapore)**. Installed versions are pinned in `package.json` and `package-lock.json`: Vapi server SDK 3.0.0, Resend 6.44.0, Twilio 6.4.0, Supabase JS 2.120.0. Official docs were read before implementing adapters. Provider fixture tests do not substitute for owner-authorised account tests.

## Voice: one Vapi runtime, ElevenLabs synthesis

The realtime path is carrier ↔ Vapi ↔ configured STT/LLM/TTS. Next.js receives authenticated business events and tool calls; it does not carry realtime audio. There is no ElevenLabs Agent and no second conversational-agent runtime.

The app creates **saved assistants** with `POST https://api.vapi.ai/assistant`, then places calls through the SDK's `calls.create`: `POST https://api.vapi.ai/call`, private-key Bearer auth, `assistantId`, `phoneNumberId`, `customer.number`, a server-owned call name, and `assistantOverrides.variableValues.leadContext`. There is no guessed outbound-call endpoint. Paid-action SDK retries are disabled. Read-only reconciliation uses call retrieval/listing and the server-owned name. [Create call](https://docs.vapi.ai/api-reference/calls/create), [create assistant](https://docs.vapi.ai/api-reference/assistants/create).

Defaults in `lib/agent.ts`:

```json
{
  "voice": { "provider": "11labs", "voiceId": "sarah", "model": "eleven_flash_v2_5" },
  "transcriber": {
    "provider": "deepgram",
    "model": "nova-3",
    "language": "en",
    "keyterm": ["World Technologies", "reverse osmosis", "ultrafiltration", "CIP"]
  },
  "model": { "provider": "openai", "model": "gpt-4.1-mini" },
  "maxDurationSeconds": 480,
  "silenceTimeoutSeconds": 30
}
```

`gpt-4.1-mini` appears in Vapi's current OpenAI model enum; it is a cost-conscious small model with tool support and a sensible starting latency/quality balance, not a measured claim of fastest performance. UI options are an explicit documented subset, not arbitrary fabricated IDs. Review model availability/deprecation notices in your Vapi organisation before publishing. Voice and STT models, keyterms, instructions and duration are versioned and editable. Changing STT provider beyond the initial Deepgram adapter requires extending the validated schema. [Model contract](https://docs.vapi.ai/api-reference/assistants/create), [Deepgram](https://docs.vapi.ai/providers/transcriber/deepgram), [Nova-3 keyterms](https://docs.vapi.ai/customization/custom-keywords).

Start with Vapi's managed ElevenLabs integration. `11labs` is Vapi's provider value. `sarah` is the stock alias shown in its current example; confirm availability and commercial rights, or select another licensed stock ID in Voice Library. Flash v2.5 is documented as supported. No voice cloning is implemented. Optionally connect your own ElevenLabs API account under Vapi Integrations and use a licensed voice available to that account. A separate ElevenLabs **Agents** subscription is not inherently needed for this TTS-only design. [Vapi ElevenLabs configuration](https://docs.vapi.ai/providers/voice/elevenlabs).

The configured fallback is OpenAI `shimmer` with `tts-1`, using Vapi's `voice.fallbackPlan.voices`. It is best effort and must be tested in your account. The prompt offers a human callback on failure. Published synthesis latency excludes other pipeline stages; the application displays conversation latency as unavailable, not as a synthesis benchmark. [Fallback contract](https://docs.vapi.ai/voice-fallback-plan), [ElevenLabs latency measurement](https://elevenlabs.io/docs/eleven-api/concepts/latency-methodology).

The structured extraction schema is in `lib/validation.ts`. This version uses Vapi's still-documented, deprecated `analysisPlan.structuredDataPlan` contract (`call.analysis.structuredData`) and accepts analysis arriving after completion. Migrating to Vapi structured outputs is a future integration update; no unsupported event name is assumed. SDK 3.0.0 represents some enum fields such as server backoff type loosely; the assistant boundary cast is deliberate and follows the official HTTP schema. Account-level contract testing remains required.

## Saved webhook server and tools

Create a random 32+ character secret locally. In Vapi Dashboard → Integrations → Server Configuration → Add Custom Credential, choose Bearer Token, header `Authorization`, Bearer prefix on. Store its credential ID as `VAPI_SERVER_CREDENTIAL_ID`, and the exact token as `VAPI_WEBHOOK_SECRET` on the app server. Set `APP_URL` to the externally reachable HTTPS origin. Use Agent → Publish to Vapi; it stores the server URL and credential reference on the saved assistants.

**Do not put a server URL in `assistantOverrides` or an inline assistant.** Current Vapi authentication docs explain that org credentials can be withheld for request-supplied server URLs. This app uses saved resource configuration to avoid that behavior. The endpoint verifies the configured Bearer token in constant time. This is shared-secret authentication, not a claimed Vapi-signed timestamp scheme; durable receipt keys protect duplicate effects. Rotate compromised tokens and use HTTPS. [Current server authentication](https://docs.vapi.ai/server-url/server-authentication).

Public route: `POST /api/webhooks/vapi`. It consumes documented `{message:{type,call,...}}` envelopes for `status-update`, final `transcript`, `end-of-call-report`, and `tool-calls`. It validates the configured phone-number ID, maps the provider call or server-generated call name to the persisted contact, and ignores caller-provided tenant/contact IDs. Tools use the documented `toolCallList` and respond with `results: [{name,toolCallId,result: JSON.stringify(...)}]`. Each result is persisted by unique tool-call ID. Tool argument validation is strict; no tool can select another record. [Events and tool response format](https://docs.vapi.ai/server-url/events).

Recordings use the current authenticated `GET /call/{id}/mono-recording` endpoint to obtain a fresh 302 signed URL, then fetch bounded audio without forwarding the private key. Artifact URLs are not assumed public or permanently valid. [Private artifact retrieval](https://docs.vapi.ai/assistants/retrieve-call-artifacts).

Server timeout is 10 seconds with a bounded exponential retry plan for informational deliveries. No event success is acknowledged before its effects and receipt commit together. Unknown call identities fail closed. Business tools never synchronously wait for a calendar write: booking returns **pending**, and confirmation occurs in the worker. Slow/failed tools return an error and the agent is instructed to request human follow-up. Only actual final transcript events appear as live text; there is no fabricated audio stream.

## Carrier and inbound callbacks

First obtain an eligible provisioned voice number or approved SIP connection independently. Check inventory, legal/business documentation and permissions with the carrier. Do not assume +65 inventory or immediate activation. Free Vapi US inbound numbers do not solve Singapore outbound calling. [Vapi phone-calling overview](https://docs.vapi.ai/phone-calling).

For Twilio: in Vapi Phone Numbers → Create Phone Number → Import Twilio, enter the already provisioned E.164 number, Account SID and Auth Token in **Vapi's dashboard**, then import. Put the resulting Vapi number ID into `VAPI_PHONE_NUMBER_ID`. No app workflow buys a number. The app's carrier dependency is only this imported ID; an approved Vapi SIP carrier can replace Twilio voice independently. Assign the saved **enquiry assistant** to that number for inbound callbacks; this application uses assigned assistants, not dynamic `assistant-request` routing. [Import guide](https://docs.vapi.ai/phone-numbers/import-twilio).

Vapi sends callback events to the saved assistant server. An exact unique known caller number attaches to that lead. Unknown or shared-switchboard identities create an unqualified inbound-enquiry contact for staff review. Incoming contact does not grant email/SMS permission. Inbound operation depends on the assigned assistant and provisioned number, not the outbound activation switch. Remove the assignment in Vapi if the operator wants inbound calls disabled too.

Twilio's current Singapore guidance requires a Twilio Singapore caller ID for domestic Singapore calls and says the non-Twilio Verified Caller ID route is no longer supported there. Recheck this and inventory with Twilio at activation. Do not substitute a verified existing business caller ID as a workaround. [Singapore voice rules](https://www.twilio.com/en-us/guidelines/sg/voice).

## Email and replies: Resend

The adapter is `sendEmail` in `lib/providers.ts`; a mailbox-provider adapter can replace it later. `resend.emails.send` uses text content and a per-message idempotency key. Successful acceptance is **sent**, never delivered/opened/read. Delivery/bounce/failure/complaint events update persisted state. [Sending API](https://resend.com/docs/api-reference/emails/send-email).

Configure an owned sending domain in Resend and publish its required SPF/DKIM records; review DMARC. Set `EMAIL_FROM` to a verified sender. Set `EMAIL_REPLY_DOMAIN` to a dedicated receiving subdomain, provision its MX record using Resend's current dashboard instructions, and enable receiving. The app sets `Reply-To: reply+CONTACT_UUID@REPLY_DOMAIN`. A verified `email.received` webhook is followed by the supported `resend.emails.receiving.get(email_id)` request for its plain-text body. Outbound and inbound messages consolidate under the routed contact. Attachments and mailbox sync are not implemented. Do not replace the MX of an existing business mailbox unintentionally. [Receiving configuration](https://resend.com/docs/dashboard/receiving/introduction), [retrieve received email](https://resend.com/docs/api-reference/emails/retrieve-received-email).

Public route: `POST /api/webhooks/resend`. Subscribe to sent, delivered, delayed, bounced, failed, complained and received events. Store the endpoint's signing secret in `RESEND_WEBHOOK_SECRET`. Verification uses Resend's SDK over the **raw body** and `svix-id`, `svix-timestamp`, `svix-signature`; a receipt with the Svix ID commits atomically with its effects. No open/read telemetry is presented. [Webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests).

Resend's current acceptable-use policy prohibits unsolicited/cold email even where a local legal basis might allow it. Imported/cold phone leads are therefore not email-eligible without a separately captured opt-in/request. Defaults are drafts; optional automation is approved fixed text for selected outcomes with explicit channel permission. There is no model-generated bulk email engine. [Resend acceptable use, updated 9 December 2026](https://resend.com/legal/acceptable-use).

## SMS: independent Twilio Messaging adapter

Set SMS `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM` separately from the Vapi voice number. Register the required Singapore sender identity and verify supported destination/sender capabilities with Twilio. Alphanumeric branded sender IDs are one-way; they cannot receive reply/STOP texts. Keep `TWILIO_SMS_TWO_WAY=false` and provide a genuine owned alternative opt-out in `SMS_OPTOUT_TEXT` (automatically appended). Only set the environment flag and UI capability on a provisioned two-way sender. [Singapore SMS guidance](https://www.twilio.com/en-us/guidelines/sg/sms).

`client.messages.create` supplies `from`, `to`, `body` and a status callback. No automatic HTTP retry is enabled. A network timeout is ambiguous because this API does not provide the app a safe create-message idempotency key. It is held for manual provider reconciliation rather than resent. [Message resource](https://www.twilio.com/docs/messaging/api/message-resource).

Public route: `POST /api/webhooks/twilio`, for incoming-capable sender callbacks and delivery callbacks. Configure the exact HTTPS URL in Twilio. The SDK validates `X-Twilio-Signature` using the configured **public** URL and the original form parameters. The endpoint also validates Account SID and inbound destination; reverse proxies must preserve the configured public origin. It returns empty TwiML and does not auto-reply. Unknown/shared inbound identities are left for staff/provider-inbox review. [Signature verification](https://www.twilio.com/docs/usage/webhooks/webhooks-security).

## Google Calendar

Create a Google Cloud project, enable Calendar API, configure OAuth consent and an OAuth web client, and obtain an offline refresh token for the sales calendar owner. Keep client ID/secret, refresh token and calendar ID on the server. Request Calendar event-write and free/busy/read permissions sufficient for the chosen calendar (`calendar.events` plus `calendar.freebusy`, or a reviewed broader Calendar scope). Production OAuth verification/consent is an account prerequisite; no fake connection button is shown.

The adapter refreshes OAuth tokens through Google's token endpoint, queries `POST /calendar/v3/freeBusy`, and creates `POST /calendar/v3/calendars/{calendarId}/events`. Event IDs derive deterministically from the meeting UUID, so an accepted-but-timed-out insert can be recovered using GET. Free/busy is rechecked before writing under the organisation lock. External writers can still race; use a dedicated calendar and resolve conflicts rather than claiming an absolute guarantee. `sendUpdates=none` and no attendees create an internal confirmed event only; customer invites are separate. [Free/busy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query), [event insert and ID contract](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert).

Without credentials, meeting requests persist as **Pending request**. Conflicts are **Conflict**, pre-dispatch failures are **Failed**, and uncertain writes are **Reconciliation required**. They never appear confirmed merely because a model requested a meeting. Availability and booking have no public webhook in this version.

## Business content, contact basis and costs

The approved initial facts were checked against World Technologies' public navigation and service descriptions: engineering/equipment, RO/UF, maintenance, water audits and CIP cleaning. No customer, certification, price, case study or guarantee was imported. Website imports are untrusted drafts and require review before inclusion in a new agent version. [World Technologies services](https://worldtechnologies.sg/).

Record the operator's reviewed B2B purpose/contact basis, its source and the time of permission changes; do not mark an entire imported CSV “compliant.” PDPC distinguishes business-directed B2B messages from messages directed at individuals. Do not infer an exemption merely from a company name or business telephone number. Review the applicable purpose, DNC rules, data-protection notices, cross-border processors, transcript/recording retention and opt-out process before activation. Audio recording defaults off in Vapi and no Twilio transport recording is enabled; enable either only after reviewing disclosure/consent and update the first-message disclosure accordingly. [PDPC DNC guidance](https://www.pdpc.gov.sg/-/media/Files/PDPC/PDF-Files/Advisory-Guidelines/Advisory-Guidelines-on-the-DNC-Provisions-1-Feb-2021.pdf). Software does not certify compliance.

All estimates and provider costs are **USD**. Planning assumptions dated 2026-12-14 are editable: voice $0.20/min, SMS $0.10/message, email $0.002/message. These are conservative user-adjustable placeholders, **not advertised current provider rates**. Calculate calls × expected minutes × configured blended rate, plus message estimates; add number rental, subscriptions, taxes and country-specific charges separately. Calls reserve up to the duration cap, then reconcile with provider-reported costs. Unknown/ambiguous actions retain reservations. Vapi's public pricing currently separates hosting from provider/transport charges, so refresh assumptions from your actual account invoices. [Pricing reference checked at implementation](https://vapi.ai/pricing).

## Agent-managed source intake and standing authorisation — 15 December 2026

Optional `POST /api/intake/leads` uses a separate 32+ character `INTAKE_API_TOKEN` and a server-configured `INTAKE_SOURCE_NAME`. It is a protected server-to-server business endpoint, not a provider webhook or a public website form. The source must be approved as an enquiry source in Agent desk. It persists supplied permission evidence and deduplicates the source event ID inside the authenticated organisation. See AGENTIC_WORKFLOW.md for its payload and website-backend responsibilities. Publishing an assistant now includes `outreachObjective` in its saved prompt; subsequent calls supply the admin's standing objective through the existing supported Vapi variable-values override. Republish the chosen agent version before account testing this update.

## Public web discovery — implemented 15 December 2026

The owner's explicit scraper authorisation supersedes the initial no-scraping restriction. The optional search adapter uses `GET https://api.search.brave.com/res/v1/web/search`, `X-Subscription-Token`, `q`, `country=SG`, `search_lang=en`, `count=10`, offset 0–9, `result_filter=web` and `text_decorations=false`; URLs come from `web.results[].url`. The key lives only in the worker environment. No search SDK or scraper service subscription is required for seed-site crawling. Configure a permitted account plan and review storage/use rights separately. Prices are operator-configured USD estimates, not an assertion about current rates.

Official sources checked for this implementation: [Brave Web Search overview](https://api-dashboard.search.brave.com/documentation/services/web-search), [GET request reference](https://api-dashboard.search.brave.com/api-reference/web/search/get), [Robots Exclusion Protocol, RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html). The crawler uses pinned `robots-parser` 3.1.2, existing HTML parser, phone validation and DNS-pinned safe fetching; limits and supported pages are in [PROSPECT_DISCOVERY.md](PROSPECT_DISCOVERY.md). No actual account search or live prospect crawl occurred during development.

## Browser voice test (no carrier) — 16 December 2026

`/voice-test` (admin only, `APP_MODE=test` only) holds a real Vapi **web call** through the browser microphone with the published saved assistant: same ElevenLabs voice, Deepgram, model, tools and webhooks as a phone call, but no `VAPI_PHONE_NUMBER_ID`. Readiness is split: **browser voice** needs `VAPI_API_KEY`, `VAPI_WEBHOOK_SECRET`, `VAPI_SERVER_CREDENTIAL_ID` and a public HTTPS `APP_URL`; **phone outbound** additionally needs the carrier number ID.

Flow: the server reads the saved assistant (`GET /assistant/{id}`, read-only) for its Vapi org ID, creates a role-play contact marked `voiceTest` (no phone/email, all permissions off, blocked from eligibility, the supervisor and message dispatch) plus a pending call record, and signs a 15-minute HS256 **public JWT** with the private key, restricted to the `APP_URL` origin and that one assistant ([JWT contract](https://docs.vapi.ai/customization/jwt-authentication)). The browser starts the call with `@vapi-ai/web` and passes only `variableValues` (`webTestSessionId`, objective, lead context). For an unbound `webCall` event, the authenticated webhook fetches the call from Vapi (`GET /call/{id}`) **before** taking database locks and binds only when Vapi's own copy shows a web call, the same assistant, the session variable of an unbound session and a start time before the 10-minute session expiry. Webhook bodies are never trusted for binding. One active browser test per organisation. Follow-up drafts are not generated for test calls. Microphone permission and Vapi/Daily connections are allowed by headers on `/voice-test` only.

Saved assistants no longer subscribe to per-utterance `transcript` events; the end-of-call report carries the full transcript. **Republish** existing agent versions to apply this. Webhook call and tool-call lookups now use indexed queries instead of loading up to 5,000 rows.

Not yet verified with a real account: JWT acceptance, the `/call/web` path, whether web-call webhooks reach the saved server URL, and audio quality. Phone audio (narrowband carrier codecs), caller ID and voicemail behaviour are outside this test.
