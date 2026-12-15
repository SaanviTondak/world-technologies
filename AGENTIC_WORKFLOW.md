# Agent-owned sales workflow

The default screen is **Agent desk**. The owner sets an objective and standing limits; the worker creates and operates the internal outreach queues. Leads/Campaigns remain records and manual overrides, not mandatory steps for every contact.

## One-time setup

In Agent desk → Set objective & rules, choose the approved source names, which are enquiries versus cold business lists, a reviewed/published agent version, approved response templates, attempt/message limits and an approximate USD queue budget. Enable the policy. Existing organisation calling windows, cooldown, global stop, concurrency, suppression and total budget still apply. Real mode still requires independent authenticated outreach activation and configured providers. Publish the agent version again after installing this update so its saved Vapi prompt includes the operator objective and callback target instructions.

Source names scope the work; source text alone never grants contact permission. CSV imports through the old Leads screen continue to grant no permissions. Agent desk's batch admission records one operator-reviewed voice-contact basis for the batch, then creates contact records, memberships and jobs automatically. Email/SMS permission is captured separately from requests.

## Automatic work

1. A source creates a validated contact and a persistent supervisor job.
2. The supervisor selects cold or enquiry instructions, creates/reuses its own queue and membership, checks eligibility and schedules the call. No per-contact campaign creation/launch is needed.
3. Vapi's language model conducts the conversation with server-bound tools. The objective is sent as an operator-owned variable, separate from untrusted lead text. Requirements, channel requests and engineering questions are recorded.
4. AI call extraction returns to a durable supervisor job. The supervisor sends permitted approved fixed text, schedules a requested agent callback, closes a declined/wrong-number record, schedules a bounded unattended retry, or produces a human handoff.
5. Replies cancel stale queued outreach. Acknowledgements need no staff task; explicit declines close the outreach; routine information requests use an approved fixed response; an explicit ISO callback time can schedule a call. Unclear or technical/commercial requests hand off.
6. The agent desk shows cases, next action, reason and ownership. Staff can take over or return a case to the agent. Final worker guards prevent dispatch under a disabled/changed policy or human ownership.

This is a bounded supervisor over the voice agent and durable business tools. It does not use a second general-purpose LLM to invent arbitrary email responses or interpret every possible written date. Unrecognised written replies and ambiguous dates go to a human. Calendar booking is supported when requested through the voice tool and enabled/connected; existing calendar limitations still apply. The supervisor does not make engineering judgments, quotations or guarantees.

Pausing retains pending jobs and blocks new agent dispatch. Changes to other policy fields create a new version and cancel old queued actions; active calls continue. Already accepted or ambiguous provider actions are not retried blindly. Existing per-call follow-ups prevent policy reevaluation from generating a second message for that call.

## Try the workflow without provider keys

Open `/` → **Run agent demonstration**. This explicitly enables a fictional demo objective and admits two fictional enquiries. Watch it create queues and calls, capture the simulated customer's email request via the same server tool, deliver a simulated approved response for the routine contact, and create one engineering handoff for the other. No manual lead/campaign creation or per-message approval is needed. All provider activity remains labelled simulated.

## Automatic first-party enquiry intake

`POST /api/intake/leads` is server-to-server, disabled in demo mode. Configure `INTAKE_API_TOKEN` (32+ random characters), `INTAKE_SOURCE_NAME` and `WORKSPACE_ORG_ID` on the application server. The fixed source must be included in the policy's approved sources and enquiry sources. The endpoint uses Bearer authentication, a size limit, rate limiting, tenant/source binding and transactional event-ID deduplication. Intake can persist while the agent is paused; re-enabling the policy evaluates stored contacts.

Example payload (example contact only; replace timestamps with the actual request time):

```json
{
  "eventId": "your-form-submission-stable-id",
  "lead": {
    "company": "Example Plant",
    "name": "Example Contact",
    "phone": "+12025550180",
    "email": "contact@example.test",
    "service": "RO maintenance",
    "painPoints": "Customer's stated request"
  },
  "request": {
    "voice": true,
    "email": false,
    "sms": false,
    "evidence": "Customer explicitly requested a phone response on our enquiry form",
    "at": "2026-12-15T01:00:00Z"
  }
}
```

Send the token from your website's backend or an approved integration service, never from public browser JavaScript. Retry the same event ID after uncertain acceptance. The source server is responsible for truthful permission evidence. Extra top-level tenant/source selectors are rejected. Unknown person duplicates are held rather than merged automatically. The World Technologies website has not been modified or connected; connecting its actual form backend is an account/integration task. Public-web prospect discovery and scraping were subsequently authorised and implemented; see [PROSPECT_DISCOVERY.md](PROSPECT_DISCOVERY.md). No purchased dataset or invented prospect data is used in real modes.

## Human boundaries

Handoffs: engineer/quotation/safety/compliance requests, unclear outcomes or replies, exceeded automation limits. Operational blockers (unreviewed contact basis, missing provider/template, budget) remain visible on the agent desk for the owner to resolve once. The app never creates blanket consent or promises an external booking because the model requested one.

Public-web discovery can now supply the cold-outreach agent automatically. Configure discovery once rather than creating individual leads or campaigns. Review-first is the default; automatic admission requires a standing reviewed phone contact basis.
