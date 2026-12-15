# Automatic prospect discovery

Implemented 15 December 2026. This supersedes the original CSV-only/no-scraper scope, following the owner's explicit authorisation to add automatic prospect discovery and scraping. No purchased contact dataset is integrated.

## Operating model

Agent desk → **Discovery rules**. Set the industry keywords (for example food manufacturing), up to three Singapore-targeted search queries, optional starting business websites and optional directory pages. The worker searches/crawls on a persistent schedule, extracts company-level contact endpoints, stores source evidence and passes admitted businesses into the existing cold-outreach agent. There is no per-lead or per-campaign creation step.

Two routes work independently:

- **Web search:** configure `BRAVE_SEARCH_API_KEY` on the worker. The real Brave Search API returns website URLs; our crawler reads the actual sites. Search snippets alone do not create leads. Account access/plan and permitted storage/use must be reviewed in that account. Missing credentials are reported; no demo fallback.
- **Starting pages:** supply canonical public HTTPS company URLs or permitted directory URLs. This requires no search subscription. A directory yields linked company homepages; the directory's own contact details are excluded. Pagination/forms/JavaScript navigation are not automated.

In demo mode **Try discovery demo** uses included fictional HTML and reserved example contacts, running the same parser, queue, deduplication, source admission and downstream calling logic. It makes no public search/crawl or paid request. The demonstration enables a fictional discovery policy; pause it afterwards if desired.

## One-time rules and admission

Review source access and business contact use, choose review-first or automatic admission, and set a business phone contact basis. Automatic admission adds `Web discovery` as a **cold** source in the current agent objective. Enable that objective separately. The standing basis is operator input, not a claim that a public listing is consent or compliant in every situation.

Candidates need website evidence of Singapore and at least one selected industry term. Automatic admission additionally needs a non-generic company title, a valid Singapore business phone, no matching suppression, no existing contact-endpoint collision and a reviewed basis. Exact domain repeats reuse the prospect. Shared numbers never merge different people; collisions stay in review. Role inboxes such as `info@` and `enquiries@` must match the website hostname; named personal addresses are excluded. Source URLs, timestamps, matched excerpts and extracted endpoints remain reviewable. Generic identity is explicitly `Business enquiries (website)`; a person, job title, equipment or service requirement is never invented.

These are transparent keyword-based fit signals, not verified purchasing intent or AI-certified quality. A real conversation must establish relevance, the right contact and requirements. Poor/generic titles or missing phones need review. Contact pages can enrich evidence first observed on a business homepage. Directory pages are not automatically admitted.

Admission grants the **reviewed phone contact basis only**. Email/SMS remain unpermitted until requested or separately reviewed. All actual calls still require explicit application activation, configured Vapi/carrier, agent policy, calling windows, USD budgets, suppression checks and—in test mode—the owner's destination allowlist. Discovering real businesses in test mode does not permit calls to numbers outside that allowlist.

## Durable execution and controls

`discover-cycle`, `discover-search` and `discover-page` jobs live in PostgreSQL and use the existing worker leases. Each run has page/admission caps; query count is bounded and run intervals are at least 24 hours for real discovery. Repeated manual clicks cannot bypass that interval. Manual runs do not create another recurrence chain. Search page offsets rotate across cycles; this does not promise exhaustive coverage.

**Pause discovery** stops new source work and discards responses from an in-flight read if the policy changed. It does not revoke already-admitted leads: pause the calling agent or use the global stop to stop their new outreach. Domain exclusions affect future discovery; suppress an existing lead to stop its outreach. Human handoffs still go to the Agent desk.

Crawler requests identify as `WorldTechnologiesProspectBot/1.0`. Public DNS addresses are checked and pinned for each HTTPS request; private/reserved addresses, non-HTTPS, credentials in URLs and nonstandard ports are blocked. The worker reads robots.txt and honours disallow/crawl-delay. A missing (404) robots file permits bounded crawling; errors, access blocks, unsupported types, redirects and oversized pages are skipped and reported. There is no login, CAPTCHA bypass, proxy evasion, authenticated/profile scraping, browser execution or PDF extraction. Use canonical URLs: redirects are deliberately not followed. Query parameters are removed, limiting duplicate/query traps. The per-host cooldown/cache is persistent within an organisation. Multiple separately operated organisations should not crawl the same sites aggressively; cross-organisation rate sharing is not implemented.

Pages are capped at 500 KB and requests have deadlines. The queue limits fan-out to first-party contact/about pages (depth two) and linked company roots from nominated directories. Web content stays untrusted evidence and cannot change objectives, grant permissions, select arbitrary records or run agent tools.

## Costs and recovery

Enter the USD cost per search request from your account plan, plus a search budget per run. The form's initial USD 0.010 is a **planning input dated 15 December 2026, not a verified provider price**. Direct page fetching has no search-provider charge, but hosting/network costs are not calculated. Search estimates are reserved against both the run cap and organisation budget before dispatch. API billing is unavailable; reservations remain labelled estimates, including failed/uncertain requests. Limits are approximate until provider billing is reconciled.

A timed-out/failed search after dispatch is marked **ambiguous**, never blindly retried. A crashed worker lease is also ambiguous. Review provider logs before acknowledging an ambiguous discovery job; acknowledging records a note and retains its cost estimate, without repeating the request. The next scheduled cycle is a distinct bounded run. Definitively failed read-only page jobs can be retried from Settings; automatic retries do not evade blocks. Excluded/rejected prospects remain excluded on subsequent discovery.

Prospects and run metadata are tenant-scoped with RLS, admin configuration/admission and sales exclusion permissions. Admitted prospect evidence is linked to the lead and cascades on lead erasure. Retention also removes expired unadmitted candidate evidence; minimal rejected/suppressed domain markers survive to prevent rediscovery. No complete page HTML is retained; the short robots cache is separate.

## Remaining account validation

The real search request contract and crawler failures are covered by network-isolated fixtures. A credentialed Brave account search and live prospect crawl have **not** been executed during development. To validate, configure a separate test organisation, use a small reviewed source/query set with automatic admission off, enable discovery, inspect evidence and skipped-page reasons, then enable admission under a reviewed basis. Validate the actual voice stack with owner-only allowlisted numbers separately before real outreach.
