# Progress: loop engineering for the helpers (12 Nov 2026)

Objective: apply the Loop Engineering Operating Rules (CLAUDE.md line 58) to the loop skeleton, then give each helper standing goals with a clear, enforced tool list.
Guardrails that do not move: approval by default, no auto-send, helpers propose and never act, tenant isolation, no model use unless an admin turns it on.

- [x] 1. Schema: loop_runs (plan and state per pass), loop_alerts.status gains 'dismissed' (schema, migration, dal, export)
- [x] 2. Engine: scoped read-only toolbox (declared tables only), plan steps recorded, maker-checker (source must resolve to a real record), proof after hand-over
- [x] 3. Circuit breakers: two failures in a row stop the loop and ask a person; NeedsPerson stops at once; stale running rows closed
- [x] 4. Compounding memory: "Not useful" mutes that key for good; counts shown in Settings
- [x] 5. Standing loops: sales (unanswered mail, quiet clients), admin (price expiry, mailbox health), secretary (overdue actions), builder (failed runs); research and marketing have none, on purpose
- [x] 6. UI: what each helper does on its own, its tools and what it may not do (Settings > helpers)
- [x] 7. Tests, check, docs, CLAUDE.md lessons, commit

Check after every step: `npx tsc --noEmit`, `npx eslint`, the relevant vitest file. Full `npm run check` before commit.
- [x] 8. Same framework for helper jobs and chat answers: plan tool, checker, ask_person, repeat guard, lessons (agents/discipline.ts, tests/discipline.test.ts)

## Product habits round (13 Nov 2026) — founder: "do every single one", UI simple
A. Rhythm: [x] finite Inbox done-for-today  [x] business status line  [x] Friday wrap in the digest (no evening email: the Inbox itself ends)  [x] safe one-tap approve from the email (employees; admins sign in)  [x] installable app (manifest and icon already existed; no offline queue)  [x] away delegation
B. Trust: [x] earned-trust meter + offer  [x] undo (stage moves only; memory already restorable)  [x] plain "what changed"
C. Input: [x] CSV import (paste cells; clients, prices)  [x] same as last time  [x] proactive suggestions (quote the waiting clients)
D. Learning: [x] first-run "what I found"  [x] My day for employees  [x] J/K keyboard
Blocked on outside things (say so, do not fake): push notifications (needs a service), a forwarding address (needs an inbound mail domain), offline approval queue, minutes saved (needs a founder number), WhatsApp (held).

## Shared clients and vision (13 Nov 2026) — founder's answers to the not-built list
- [x] 1. Chat: a "Brought in by others" part with who brought each client; anyone may work any client like their own (same functions), audited
- [ ] 2. Vision: images and PDFs read by a vision model; evaluate candidates on synthetic labelled documents before trusting; optional VISION_MODEL stays unset unless the evaluation says so (D26)
- Later (founder): push, offline queue, minutes saved, price-book undo, WhatsApp. Kept as is: forwarding via the connected mailbox, admin sign-in for one-tap.
- [x] 2. Vision: transcript pipeline, 16-document labelled set, models compared (Haiku 5.5 stays), tests/vision.test.ts

## Run-the-business round (13 Nov 2026) — founder: build 1,2,3,4 (with explicit warnings),5,6,8 from the list
Phase 1 (safety and money): [x] 8a pause-everything  [x] 8b Money page (receivables, payables)  [x] 6 fraud guard (changed payment details)
Phase 2 (chain and suppliers): [x] 3 order-to-cash chain (next step prepared)  [x] 5 supplier side (supplier orders, RFQ, compare)
Phase 3 (plan and goals): [x] 2 goals with live progress  [x] 1 daily plan, one tap  [ ] 4 standing orders (explicit warnings; send only with a second switch)
Rules: approval by default; standing orders are the founder's explicit exception to "nothing is sent without Do it" and need their own OFF-by-default switch; no amounts or limits are defaulted.
Agents question: answered in chat (DOM/accessibility-tree browsers, sandboxes); not built now.

## Portal trials (13 Nov 2026) — founder: "go on with the trials"
Goal: score a DOM/accessibility-tree browser agent (no screenshots) against a fake supplier portal, locally with Chrome via playwright-core. E2B itself needs an account and key: not tested, said plainly.
[ ] 1 fake portal (login, price list download, invoices, order form, decoys, prompt injection, a layout change)  [ ] 2 browser + agent loop (DOM snapshot, guardrails: host allowlist, writes blocked without approval)
[ ] 3 trial run on Haiku 5.5 (score, steps, tokens, cost)  [ ] 4 tests (portal and guardrails without a browser; browser tests skip if none)  [ ] 5 write up and commit
- [x] portal trial: fake portal, browser layer, agent loop, 12/12 on Haiku 5.5, harness tests; E2B and real portals not tested

## Trial 2: E2B sandbox (13 Nov 2026) — key is in .env
[ ] smoke test (create, run, destroy; time)  [ ] Chrome inside (install at start vs template)  [ ] portal + Chrome in the sandbox, agent outside over CDP  [ ] 12 tasks; startup, cost, isolation checks  [ ] write up
Then trial 1 (a real portal, read-only) and 3 (the connector), in that order.
- [x] trial 2 (E2B): template, computer server, isolation 11/11, 12/12 tasks in fresh sandboxes

## Trial 1: a real portal, read-only (13 Nov 2026) — founder gave the login URL and permission; task: download the most recent target slips
E2B cost of trial 2 per the founder: $0.06 in total (about 40 sandbox jobs across all runs).
Plan: [ ] make the browser layer work on a real login (login paths, extra origins, any username box, binary downloads)  [ ] recon: look at the public login page, no credentials  [ ] credentials in .env (PORTAL_URL, PORTAL_USERNAME, PORTAL_PASSWORD), never in chat  [ ] run locally first (no third party sees the password), read-only, polite pace, files kept locally (gitignored), not ingested  [ ] write up

## Chat approvals and loose ends (13 Nov 2026) — founder: agents take approvals, declines, edits from chat; tighten loose ends
- [x] chat/approve.ts (approve, decline, change; one card, last 8 messages, Jev decides)  [x] platform facts in every helper's brief  [x] eval suite approval_reply  [x] tests (9)  [x] guard test and stale tool list fixed  [x] docs
- [x] full `npm run check`: 629 passed; start.test.ts and web.test.ts timed out under load and pass alone  [x] `npm run evals:jev` run 13 Nov: approval_reply 30/30, routing 55/56 (one label arguable), all other suites 100%

## Build round (13 Nov 2026) — founder: build 1-7 of the audit, Admin owns a unified filing system, ad-hoc lines VERY important, horizontal for everyone
Plan: [x] 0 horizontal scrub (tests, docs, CLAUDE.md) + who-it-is-for rule
[x] A filing: Admin-owned registry (agents/filing.ts), codes at creation + sweep, /filing tree page, CSV + JSON export, tests/filing.test.ts (6)
[x] adhoc: one-off quote lines (typed price/cost, marked, approval as always), tests/adhoc.test.ts (6)  [x] 6: admin-set dated FX (agents/fx.ts, Settings form, conversion in draftQuote)
[x] 1 dead ends become buttons (supplier pick, markup from real values, ask suppliers / give price)  [x] 2 quote document page /quote/<id> (code, company details, optional terms), Settings form  [x] 3 unpriced enquiry: tap Ask suppliers, and when the supplier's price is approved the client chat is told once (onPricesAdded)  [x] 4 questions asked side by side
[x] 5 profit this month on the owner view  [x] 7 reorder alert; contacts from mail: not built, said plainly
Check after every step: tsc, eslint on touched files, the relevant vitest file. Full `npm run check` at the end. The other terminal is editing too: re-read a file before every edit.

## Lazy-outcomes round (14 Nov 2026) — founder: build 1 (chase anything), 2 (Admin), 3 (Sales), 4 (Admin), 5, 7 (regulars first), 8, 10
Already existed, reused: quiet-quote follow-up (chat/followup.ts), payment request and reminders (chat/chain.ts), reply drafts for client mail (chat/intake.ts), "same as last time", Today's plan (web/plan.ts = one tick-box card for every waiting preview, so every new draft below lands there), away delegation, away strip.
Plan: every producer below only PREPARES a preview in a client's chat (fixed wording, no model); "Do it" is still the approval; nothing new sends by itself.
- [ ] A. chat/chase.ts: supplier chase (supplier order gone quiet, new kind supplier_chase) + regulars check-in (kind checkin; regulars only) + "Look for more to chase" button (/inbox/chase)
- [ ] B. chat/repeat.ts: repeat rules (table repeat_rules, "every week / 2 weeks / month") + a regular's usual reorder prepared as a preview (3 + 5)
- [ ] C. Admin renewals: expiring facts -> renewal note (kind renewal) in the client's chat, else an alert with the note as draft (trackDeadlines was never run: wire it)
- [ ] D. Month pack (Admin): /filing/month CSV from filing codes + an alert in the first days of the month
- [ ] E. What to charge: past prices as one-tap choices for a one-off line (real values only)
- [ ] F. While you were away: return summary after a delegation ends (decided for you, waiting, new), "Got it" once
- [ ] G. strings (en/ms/zh), tests per piece, CLAUDE.md rules, handoff docs/handoff/S-lazy-outcomes.md, full npm run check
Not possible / said plainly: no stock levels exist, so "running low" is read from a client's own ordering pattern only; email is the only channel (WhatsApp held); suppliers have no chat of their own, so supplier drafts live in the client chat the order came from.
- [x] Lazy-outcomes round 14 Nov: A chase (chat/chase.ts + button), B repeat rules and pattern previews (chat/repeat.ts, table repeat_rules), C renewals (chat/renewals.ts), D month pack (/filing/month), E past prices for one-offs, F back from away. Tests: chase 5, repeat 4, renewals 3, monthpack 2, away 2, adhoc +1. Handoff docs/handoff/S-lazy-outcomes.md. Full npm run check: see below.

## Helpers tab (14 Nov 2026) — founder: a fourth tab for the helpers, numbered workers, job lists with priority, background work, all shown there
- [x] agents/overview.ts (view, addJob, setPriority, dropJob, setWorkers, beat)  [x] numbered workers and priority in agents/team.ts  [x] web/helpers.ts + routes + strings en/ms/zh  [x] chase button moved off the Inbox  [x] tests/helperstab.test.ts (6)  [x] CLAUDE.md (four tabs, show only when it matters)  [x] docs/handoff/S-helpers-tab.md  [x] Business duplicate removed, Helpers tab number  [x] full npm run check: 80 files, 662 tests pass

## Deploy and mail out (14-15 Nov)
- [x] Dockerfile, .dockerignore, railway.toml, /health, HOST, graceful stop, nightly database backup (ops/backup.ts), docs/DEPLOY.md
- [x] Mail out from the connected mailbox (integrations/send.ts, wired in chat/session.ts deliver); tests/send.test.ts
- [ ] Not tried against a real Gmail account yet (needs the founder's Google sign-in)
- [x] Daily cap on the helpers' computer in minutes (workflows/usage.ts, Settings, Helpers line); business time zone for Inbox snoozes (Settings); tests/limits.test.ts. Before-launch item 9 removed, 4 and 19 narrowed.

## Terrarium: start-a-business path (17 Nov 2026) — founder's direction, see docs/direction.md
Plan (three bullets): (1) Marketing helper gets everything it needs, for any business; (2) Ideation: Admin leads a founder interview and market research, YC-style, no "surprise me"; an existing idea skips to Plan; (3) Plan: a new "My business" tab the Admin keeps up to date from every chat, and a change of direction is never applied until the whole team has evaluated it and a person says Do it.
Decisions (founder, 17 Nov 2026): Malaysia first, then US. The product never promises income. Show costs plainly. Everything for the first path is below; later steps (launch, first customer, money) are discussed later.
Open (asked): which channels first for marketing; whether the YC and other materials will be supplied or written from what I know.

A. Marketing (all businesses)
- [ ] A1 What it reads: audience, offer, brand notes, price list, past messages and their outcomes; no invented facts (partly: it reads all memory; the blueprint in C1 will be its main source)
- [x] A2 What it makes: single posts (save_post_draft, channel limits checked), positioning, calendar, site text, outreach list (save_marketing_doc; list rows need a page the helper opened), result of a post (record_post_result: only numbers a person gave). tests/marketing-post.test.ts, tests/marketing-publish.test.ts
- [x] A3 How it goes out: key placeholders in .env.example, Connection status rows, Facebook adapter after "Do it" with sending on (marketing/connections.ts, publish.ts); every other channel says a person posts it. NOT tested against live services; no ads money is ever spent
- [x] A4 What it learns: scoreboard on the Marketing card in Helpers, counted from recorded events (marketing/scoreboard.ts)
- [x] A5 Standing check unconfirmed_posts (agents/standing.ts), tests
B. Ideation (Admin)
- [x] B1 business_stage in organisation settings; entry choice on My business ("Help me find an idea" or "I already have an idea"); the Admin speaks first in its own chat
- [x] B2 Founder profile: kept in the owner part of the plan from the person's own quoted words; no idea is written until MIN_OWNER_FACTS (4) are on record (platform rule)
- [x] B3 Playbook in strategy/playbook.ts (written from public YC and related material; founder will add more); every idea Unverified until a non-chat source backs it (tag on the page)
- [x] B4 start_research from the chat: Research reports back in the same chat
C. Plan and "My business" tab
- [x] C1 Blueprint: plan/plan.ts, versions in agent_outputs (append-only), each part keeps its sources (quotes are checked against the chat by the platform)
- [x] C2 Tab "My business" (/mybusiness, fifth tab, live zone, phone and desktop checked in a browser)
- [x] C3 Jev question "is this message a change of direction?" (plan/direction.ts, suite direction_change: 93% overall and 100% when sure); the hard gate in code stays the safety
- [x] C4 Direction change: propose_direction_change; chat starts an Admin job, the job needs Research, Marketing and Sales to have really reported (platform reads their finished jobs), card in Inbox, plan changes only on Do it (edit works), audited. tests/plan.test.ts

## Accounting helper (17 Nov 2026) - Session 18 first slice
- [x] Seventh role, flag, tables, tools, Stripe read-only reader, standing check deadlines_due, Money page block, Connection status row, tests/accounting.test.ts
- [x] Per-business Stripe key  [x] deadlines in the daily brief and at the top of the Inbox  [x] deadlines first in the daily email  [ ] which taxes and deadlines first (ask the founder)  [ ] a same-day email when one is missed
- [x] Session 19 first slice: compliance flag, requirements + flags tables, 4 tools, "What the law asks" on My business, tests/compliance.test.ts
- [ ] Session 19 not built: requirements to deadlines; automatic check of prepared items against the list (needs a Jev suite)
- [x] Builder helper removed (17 Nov 2026): role, chat, Jev route, strings, migration, tests; workflow engine kept
- [ ] Run `npm run evals:jev` again (ROUTE_QUESTION lost an option); the builder_kind suite was deleted

## Removing the workflow engine (founder, 17 Nov 2026: "just clean it entirely. only keep the minimal approvals")
Plan: (1) keep what is not the engine: the spend ceiling (workflows/usage.ts moves to config/usage.ts); approvals become plain cards with no workflow, no approval mode, no trust meter, no activation, no auto-approval rules; (2) delete workflows/*, the Business/Operations workflow pages and routes, shadow mode, workflow tasks, the dispatcher, the strategy workflow nodes and the Jev "execution" question; (3) drop the workflow columns from SCHEMA and a migration (old tables are left in existing databases, nothing is dropped that holds history), fix or delete the tests, update CLAUDE.md, master.md and the handoff.
- [ ] A: move usage.ts
- [ ] B: approvals without workflows (approvals.ts, core.ts gate/emit, jev.ts, extraction, csvimport, integrations, memory, standing)
- [ ] C: delete engine files, pages, routes, mailbox wiring, strategy nodes, Jev execution suite
- [ ] D: schema + migration + dal + export
- [ ] E: tests fixed or deleted
- [ ] F: docs
- [x] Workflow engine removed (see docs/handoff/S-workflows-removed.md); A to F above done except the items listed there as not done
- [x] master.md: Sessions 20 to 29 written (the ten gaps to many self-running businesses)
- [x] Session 25 first slice: stop/allow a kind, list of what runs by itself, daily limit (docs/handoff/S25.md)
- [x] Session 26 first slice: retries with backoff, dead-letter list, fairness between businesses (docs/handoff/S26.md)
- [x] Session 27 first slice: outside mail fenced and flagged, spend caps on supplier orders, unusual-order note, model gate (MODEL_GATE=1, evals:approve) (docs/handoff/S27.md)
- [x] Session 29 first slice: bill from recorded use (no prices set), restore an export into a new business, hand a business to another admin (docs/handoff/S29.md)
- [x] Session 30: unverified items cleared (4 test fixes, Jev evals, phone and handover pages looked at); Stripe money-in (webhook, reference match, auto-mark, refunds); operator reads replies, learns, proposes calls; seed carries standing-check switches (docs/handoff/S30.md)
