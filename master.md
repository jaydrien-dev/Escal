# Build Sessions: Escal, Asia Middleman Platform (provisional name, spec D25)

**Version:** 0.6, 10 Nov 2026
**Companions in the repo:** `CLAUDE.md` (standing rules), `spec.md` (product spec, v0.9), `design/tokens.json` (Ledger design tokens), `docs/handoff/` (session handoffs, created in Session 0)

---

## How to use this file

- **One session = one section below.** Start a fresh Claude Code session for each one. Do not carry context from one session into the next.
- **Start prompt for every session:**
  > Run SESSION N from master.md. Read CLAUDE.md, the handoff at docs/handoff/S(N-1).md if it exists, and the spec sections listed under "Read first" for SESSION N. Follow the Build list and make every Done-when item pass. Do not start the next session. At the end, write docs/handoff/SN.md.
- **Finish a session** by completing its Done-when list, then writing `docs/handoff/SN.md` with: what was built, what was tested, what was not tested, decisions made (and added to `docs/decisions.md`), and questions for the founder.
- **Stop when a session is done.** Do not begin the next session, even if there is time left.
- **If a Done-when item cannot pass,** stop, record it in the handoff, and ask. Do not mark it done.

---

## Session index

| # | Title | Spec sections | Depends on |
|---|---|---|---|
| 0 | Scaffold, tenancy, feature flags, audit | 4, 5, 10 | none |
| 1 | Accounts and roles | 9A | 0 |
| 2 | Data model, approvals, audit events | 9, 9.1A, 10 | 1 |
| 3 | Ingestion and extraction | 11, 2, 8 | 2 |
| 4 | Jev decision layer | 4 (principle 8), 5.1 | 2 |
| 5 | Shared memory | 11A | 3, 4 |
| 6 | Workflow engine and builder (creation) | 7.1 to 7.5, 8 | 2, 4 |
| 7 | Departmental agents | 6 | 3, 5, 6 |
| 8 | Strategy agent and onboarding workspace | 6.1, 6.4 | 5, 6, 7 |
| 9 | Builder as observer | 7.6 | 6, 7 |
| 10 | Evaluation harness | 11.3, 17.5 (M7) | 3, 4, 7 |
| 11 | Web app: shell, Inbox, approval cards | 9.1, 4, design system | 2, 7 |
| 12 | Web app: Chat, Business, Settings, memory library | 6.4, 7, 9A, 11A | 8, 11 |
| 13 | Integrations (behind flags) | 13.1, 13.4 | 3, 12 |
| 13A | Email from any provider (IMAP, OAuth) | 13.1, 13.4, 14.1 | 13 |
| 13B | Workplace files and calendar (Google, Microsoft) | 13.1, 13.2, 13.4 | 13A |
| 13C | Evidence-first drafting and shadow mode | 7.3, 7.6, 7.7, 11A | 13A |
| 13D | Assisted-manual and manual steps with evidence | 7.3, 7.7, 9.1 | 13C |
| 13E | Page reader for public pages (no logins), only when a pilot needs it | 13.1, 13.4, 14.1, D31 | 13D |
| 13F | Work comes to people (digest and one-tap links) | 7.7, 9.1, 9A | 13D |
| 13G | New mail starts the live workflow (dispatcher) | 7.3, 8.2, 7.7 | 13D, 13F |
| 13H | One job record from intake to close | 7.3, 8.2, 9.1, 11A | 13G |
| 13I | Owner view: margin, exceptions, backlog | 6.4, 9.1 | 13H |
| 14 | Release readiness | 17.2, 17.5 (M10), 18 | all |

---

## Standing rules (every session)

1. **Approval by default.** Any change to a record, any message to a third party, and any money-related change needs approval. Auto-approval is off. Exception-only mode is locked behind measured accuracy and an admin's approval.
2. **No auto-send.** Nothing leaves the system to a third party without approval in this build.
3. **Jev decides; the LLM writes.** Every typed decision (routing, classification, confidence scoring, memory risk tier) goes through the Jev module. No LLM call may substitute for a Jev decision. If Jev is unavailable, stop the workflow and route to a human.
4. **Generation model:** OpenRouter only, no direct Anthropic use (founder, 4 Nov 2026). `OPENROUTER_API_KEY` and `LLM_MODEL` pick the model; `agents/llm.ts` is the only code that calls it. The chosen model must pass the evaluation harness for its tasks, and the audit trail records the model actually used.
5. **Every value has a source reference.** A value with no source fails validation.
6. **Tenant isolation.** Every table, query, file path, and cache key includes `tenant_id`. Keep cross-tenant tests passing.
7. **Audit log is append-only,** enforced at the database level, not only in code.
8. **Customers never see code.** Show plain-English summaries, step diagrams, and change diffs.
9. **Builder workflows use only these step types:** extract, lookup, compare, compute, draft, route, request_approval, send, update_record, notify, log. Validate every definition against the schema before it can run.
10. **Proposers, not actors.** The builder observer and the strategy agent never change live data. They create approval items or draft versions.
11. **Last-admin rule.** An organisation always has at least one active admin. Enforce it in the service layer and the database.
12. **Feature flags default OFF:** accounting, e-invoicing, HR, WhatsApp, any third-party send, idea-to-business intake (Stage D).
13. **No real customer data.** Use `fixtures/synthetic/` and `fixtures/labelled/`. Real data is gated by spec section 17.2 and is not allowed in this build.
14. **No secrets in code.** Use environment variables and a committed `.env.example`.
15. **Every user-facing screen shows an "early version" label.** UI text is written in English first, with keys for Bahasa Malaysia (ms) and Mandarin (zh).
16. **No built-in price watching (spec D24).** Price watching exists only as a workflow the builder created and a customer approved. No agent runs it by default.
17. **Stop and ask** on any item in "Open decisions" below, and on any `[VERIFY]`, `[OPEN]`, or `[DEFERRED]` item that blocks work. Do not guess legal, tax, pricing, or threshold values.
18. **Horizontal product (spec D28).** Nothing industry-specific in code, tests, fixtures, docs, or UI. Use generic terms: supplier, client, item, order, price.

---

## Open decisions (never decide these in a session)

These need a founder decision. If a session needs one, it records a placeholder marked TBD, lists it in the handoff, and asks.

- Pricing model, margin targets, cost per customer, gross margin targets
- Launch accuracy thresholds (`config/thresholds.json` stays TBD)
- Jev confidence threshold for routing (config value, TBD)
- Cost cap per workflow run (config value, TBD)
- Audit log retention period
- Invitation expiry period (placeholder 7 days in config, marked TBD)
- Two-admin recommendation (D16): implement as a visible warning only, never a block
- Glossary governance and review rules
- Interface layout: decided 5 Nov 2026 (Inbox, Chat, Business, Memory and privacy; Settings is a link beside the early-version label)
- Ledger token additions: `warning` and status tokens (amber, grey) are needed but not yet approved
- 3D intro animation: do not build until decided
- Mobile layout of the business diagram
- Notification channel for background research (email, push, or none)
- WhatsApp access route and API terms
- Penetration test timing
- Keyboard shortcuts: optional, after the first pilot
- Model routing by difficulty (D26): needs an evaluation per model tier before any task moves off the single model set in `LLM_MODEL`
- Per-organisation trained models and their delivery to customers (D27): not before Stage C; needs counsel review and provider terms check
- Whether a model may train on money and commitment items, even in derived form (spec 11A.6, rule 2)
- Clone readiness: the shadow match rate that counts as ready, how long to wait for a human action, and how far back evidence is read (Session 13C)
- Reminder intervals and default due times for assisted and manual tasks (Session 13D)
- Digest time of day, one-tap link expiry and which mail service sends it (Session 13F; placeholders `DIGEST_HOUR_UTC` = 1 and `LINK_EXPIRY_HOURS` = 48 in `config/asks.ts`; SMTP by environment variables)
- Spend and honesty placeholders in `config/asks.ts`: the daily ceiling on automatic model calls (`DAILY_AUTOMATIC_MODEL_CALLS` = 300) and the share of a plan's steps that must rest on evidence (`MIN_EVIDENCE_COVERAGE` = 0.5)
- How long before a run no person answered is called "none seen" (`NONE_SEEN_AFTER_HOURS` = 48, a placeholder; an admin can set another)
- Reminder gap to the admin for an overdue task (`REMIND_ADMIN_AFTER_HOURS` = 24) and default due times (Session 13D)
- Page reader limits: `WEB_MIN_INTERVAL_MS`, `WEB_MAX_BYTES`, `WEB_MAX_HOPS`, snapshot retention, per-site terms of use `[VERIFY]` (Session 13E)
- Placeholders in `config/asks.ts` to tune with real use: differences before a question (2), hand-done items before an offer (5), messages before the first draft appears by itself (10)
- Page reader: rate limits per site, snapshot retention, and per-site terms-of-use checks `[VERIFY]` (Session 13E)
- Job record (Session 13H): the stage names and what counts as closed; the reference format; how long a job may sit before it is called stuck; how a job is told apart from another in the same conversation (placeholder: the conversation, plus a reference in the text if there is one)
- Clients and stages (decided 8 Nov 2026, see "REVISION to 13H and 13I"): the stage names, what counts as closed, stage deadlines, whether employees see all clients by default, which helper starts from chat first
- Owner view (Session 13I): which differences count as an exception, the age bands for backlog, the fewest closed jobs before a time or margin figure is shown (placeholder 10), and what counts as an error that reached a client or supplier
- Flowchart steps (7 Nov 2026): the safety net on steps in one run (`MAX_STEPS_PER_RUN` = 200 in `workflows/engine.ts`, a placeholder), how deep workflows may run workflows (`MAX_NESTING` = 3), how often waiting runs are looked at (every minute), and whether two named people may ever be required to approve (today: no, one admin decides)
- Helper tasks (7 Nov 2026): turns per helper (research 10, builder 8, others 6), how many run side by side (4), jobs handed over from one job (4), and whether a helper may ever raise an approval card of its own (today they only report)
- Builder chat: how long a pasted message may be before it is read in parts, and the most parts (`MAX_PART_CHARS` = 1500, `MAX_PARTS` = 8 in `config/asks.ts`, placeholders); whether an approval can require two named people (a procedure asked for it; today one admin decides)
- Reading employees' work mailboxes: legal and consent review before real data (spec 17.2, PDPA `[VERIFY]`)

---

## SESSION 0: Scaffold, tenancy, feature flags, audit

**Read first:** CLAUDE.md; spec.md sections 4, 5, 10.

**Build:**
- Choose the stack. Record each choice in `docs/decisions.md` with one line of reason. Keep dependencies few.
- Set up lint, typecheck, test runner, CI pipeline, a README with setup steps, and `.env.example`.
- Create the directory layout: `accounts`, `ingestion`, `extraction`, `decisions` (Jev), `memory`, `approvals`, `audit`, `workflows`, `agents`, `strategy`, `integrations`, `tenancy`, `evals`, `web`, `config`, `fixtures/synthetic`, `fixtures/labelled`, `docs/handoff`.
- Build the tenant model and one data-access layer. All queries pass through it and require `tenant_id`. No raw queries outside it.
- Build the feature-flag system. All flags default OFF: accounting, e-invoicing, HR, WhatsApp, third-party send, idea-to-business intake. Flag changes are audited.
- Build the append-only audit table. The application role gets no UPDATE or DELETE rights. Add a database trigger that rejects both, as a second layer.
- Create the design token location: copy `design/tokens.json` in unchanged. Do not change its values in this session.

**Out of scope:** business entities, product screens beyond a placeholder page with the "early version" label.

**Done when:**
- [ ] CI passes on the empty suite and on the tests below.
- [ ] A test proves a cross-tenant read fails. Deliberately break the scoping once and record that the test failed.
- [ ] An UPDATE and a DELETE on the audit table are both rejected by the database. Test both.
- [ ] A test asserts every flag defaults to OFF.
- [ ] `fixtures/synthetic/` exists and contains a README stating no real data is allowed.
- [ ] `docs/decisions.md` records the stack.

**Handoff:** `docs/handoff/S0.md`

---

## SESSION 1: Accounts and roles

**Read first:** CLAUDE.md; spec.md section 9A (all); decisions D15, D16, D17.

**Build:**
- Organisation, profile, and membership. One organisation per profile.
- Sign-up with email and password. Hash passwords with a standard algorithm (argon2 or bcrypt). Record the choice in `docs/decisions.md`.
- Creator becomes the first admin.
- Two roles: admin and employee. Employees see only the workflows and step types an admin assigns.
- Invitations by email. Invitations expire after the configured period (placeholder, TBD).
- Suspend, never delete. A suspended profile loses access immediately.
- Last-admin rule: block removing, suspending, or demoting the last active admin. Enforce it in the service layer and in the database.
- MFA (TOTP) required for admins. Session timeout and device logout for everyone.
- Warning when an organisation has only one admin. The warning does not block anything.
- Privacy notice and consent record at sign-up. The notice text is a placeholder marked `[VERIFY]`. Do not treat it as legal text.
- Audit every account change: invitations, joins, role changes, suspensions, approval-rule changes.

**Out of scope:** SSO, multi-organisation membership, billing.

**Done when:**
- [ ] Tests: last admin cannot be removed, suspended, or demoted (service layer and database).
- [ ] A test shows one organisation cannot read another's profiles or data.
- [ ] A suspended profile is blocked on the next request.
- [ ] An expired invitation cannot be accepted.
- [ ] An admin without MFA cannot complete an admin action.
- [ ] Each account change appears in the audit log.

**Handoff:** `docs/handoff/S1.md`

---

## SESSION 2: Data model, approvals, audit events

**Read first:** CLAUDE.md; spec.md sections 9 (all), 10, 11A.5, 8.2.

**Build:**
- Migrations for every entity in spec section 10, plus memory item and correction event from section 11A.5. Every table has `tenant_id`.
- Approval service: create, approve, reject, escalate on timeout, delegate. Delegation is time-limited and audited.
- Approval card payload with exactly the fields in spec section 9.1: plain-English change, before and after values, source link, confidence and reason, workflow and step, suggested action, deadline and escalation path.
- Approval mode per workflow. Every workflow starts in approval mode. Changing mode requires an admin's approval and is audited.
- Audit events record actor, action, entity, before, after, source, and the model, prompt, and workflow versions used.
- Auto-approval rule table: exists, is off by default, and no code path enables it in this session.

**Out of scope:** any agent logic, ingestion, Jev.

**Done when:**
- [ ] Tests: approve, reject, escalate, and delegate each work, and each step appears in the audit log.
- [ ] A snapshot test matches the approval card payload to the fields in spec section 9.1.
- [ ] Changing a workflow's mode without an admin's approval fails.
- [ ] Auto-approval is off by default, and a test confirms no code path enables it.

**Handoff:** `docs/handoff/S2.md`

---

## SESSION 3: Ingestion and extraction

**Read first:** CLAUDE.md; spec.md sections 11 (all), 2, 8.1 and 8.3.

**Build:**
- Ingest `.eml` (with attachments), PDF, Excel (`.xlsx`), images, and pasted plain text. Store each original with a SHA-256 content hash. Deduplicate by hash.
- Extract price values into the canonical schema. Each field carries a source location (page, cell, or line).
- Reject any extracted value that has no source reference.
- Tenant glossary: human-entered entries apply directly. Agent-proposed entries go to a review queue and are never applied automatically.
- Order confirmation: extract the order, compare it with the quote and the price used, and create an approval request for any mismatch.
- Extraction assist uses the model set in `LLM_MODEL`. Per-field confidence scores come from the Jev module (Session 4). Until then, mark confidence as `pending` and do not route on it.
- Route incoming items through a routing interface that Session 4 fills in. Do not route with an LLM.

**Out of scope:** WhatsApp, portal capture, Jev itself.

**Done when:**
- [ ] Each synthetic fixture type ingests end to end.
- [ ] Ingesting the same file twice stores it once (hash test).
- [ ] A value with no source reference fails validation (test).
- [ ] An order confirmation mismatch creates an approval request (test).
- [ ] An agent-proposed glossary entry is not applied until a human approves it (test).
- [ ] `fixtures/synthetic/` contains a case for each hard case: amendment, mid-validity change, PDF attachment, screenshot, multi-supplier email, and mixed-language message. All synthetic.

**Handoff:** `docs/handoff/S3.md`

---

## SESSION 4: Jev decision layer

**Read first:** CLAUDE.md; spec.md sections 4 (principle 8), 5.1, D8, D9.

**Before writing any code:**
- Read TypeSafe's current Jev documentation and SDK. Record the SDK version, the typed-question format, the authentication method, and the pricing note in `docs/decisions.md`.
- If the documentation cannot be reached, **stop and ask.** Do not guess the API. Do not add an LLM fallback.

**Build:**
- One typed Jev module. Every call goes through it.
- Decisions it serves: routing (order confirmation, enquiry, document, other; a builder-created workflow may add its own labels); memory risk tier (money, commitments, identity, general); confidence scoring for extracted fields.
- Log every call to the audit log: question, state, answer, confidence, and model or SDK version. Keep the state minimal, and document which fields it contains.
- Confidence below the threshold (config, TBD) routes to a human with the reason shown.
- Jev outage or timeout: stop the workflow and route to a human. No LLM substitution.
- Store each prediction with a placeholder for the human label, for calibration in Session 10.
- Wire the routing interface from Session 3 to this module.

**Out of scope:** the evaluation harness itself (Session 10).

**Done when:**
- [ ] Routing works on synthetic fixtures.
- [ ] A simulated Jev outage stops the workflow and routes to a human (test).
- [ ] Every Jev call appears in the audit log (test).
- [ ] A lint or grep test confirms no typed decision is made by an LLM call.
- [ ] The confidence threshold is in config and marked TBD.
- [ ] `docs/decisions.md` records the Jev SDK version and typed-question format.

**Handoff:** `docs/handoff/S4.md`

---

## SESSION 5: Shared memory

**Read first:** CLAUDE.md; spec.md section 11A (all); decisions D22, D23.

**Build:**
- Memory store with three types: documents (originals with hash), facts (entity key, field, value, unit, currency, validity dates), and observations (agent proposals).
- Add `training_eligible` (default `unknown`) and a consent reference to every memory item. Create dataset snapshot and model registry tables as schema only. Build no training code (spec 11A.6, D27).
- Trust levels: verified, employee-provided, agent-observed. Any output that uses a memory item shows its trust label.
- Any employee can upload a document. Restricted documents (pricing, HR) are visible only to roles allowed to see them.
- Assign a risk tier to every new or changed item through the Jev module. Money, commitments, and identity always need approval. General items may be accepted automatically only in exception-only mode, and the acceptance can be reversed.
- Corrections: create a correction event with old value, new value, reason code (wrong value, wrong source, outdated, wrong entity, other), and an optional note. Corrected facts are superseded, never overwritten.
- Updates: a new item with the same entity key proposes to supersede the current one. Validity conflicts are flagged. Two conflicting items from different employees create a conflict item in the Inbox. Nothing is picked silently.
- Usage link: a `memory_usage` table recording which memory items each agent output used. Session 7 must call this. Build the recording API now.
- Propagation: when a fact is corrected, list affected outputs in the Inbox as "affected by correction", with a suggested action (requote, resend, or no action). Sent outputs are never changed silently.
- Archiving a document retires the facts derived from it; nothing is deleted and an admin can restore it. The audit log records the archiving.
- Agent-observed items are not used as facts until a person approves them.

**Done when:**
- [ ] Tests: supersession does not overwrite history.
- [ ] Tests: conflicting items create an Inbox conflict item.
- [ ] Tests: a sent output is not changed when its fact is corrected.
- [ ] Tests: an agent observation is not used as a fact before approval.
- [ ] Tests: archiving a document retires its derived facts, keeps the original and logs it.
- [ ] Tests: a restricted document is hidden from an unauthorised role.
- [ ] Tests: the `memory_usage` link is recorded.

**Handoff:** `docs/handoff/S5.md`

---

## SESSION 6: Workflow engine and builder (creation path)

**Read first:** CLAUDE.md; spec.md sections 7.1 to 7.5, 8 (all), 5.2; decisions D3, D14.

**Build:**
- Workflow definition schema. Allowed step types are exactly the eleven in the standing rules. Reject any other type, with a plain-English reason.
- Engine runs only validated, active workflow versions. Run lifecycle as in spec section 8.2.
- Versioning: keep the active and the previous version. One-click rollback.
- Builder: turns a plain-language request into a definition. Ask at most one clarifying question.
- Plan view (plain English): trigger, data read, changes made, what needs approval, what the workflow will not do.
- Diagram data for the step view.
- Sandbox test on synthetic data before activation.
- Activation is an approval event.
- Dry-run mode is on by default for new workflows.
- Cost cap per run from config (TBD).
- The builder uses the model set in `LLM_MODEL` to draft the definition. Validation is deterministic, not done by the LLM.
- Definitions are stored internally. Customers see only the plan, diagram, and change summary.

**Out of scope:** the observer (Session 9), departmental agents (Session 7).

**Done when:**
- [ ] A plain-language request becomes a workflow that passes schema validation and runs in the sandbox.
- [ ] The workflow cannot run before activation is approved (test).
- [ ] A disallowed step type is rejected with a plain-English explanation (test).
- [ ] Rollback restores the previous version in one step (test).
- [ ] The builder asks at most one clarifying question (test).
- [ ] No customer-facing output contains code (test on the plan view text).

**Handoff:** `docs/handoff/S6.md`

---

## SESSION 7: Departmental agents

> **Changed 6 Nov 2026 (spec D33).** Six helpers now: the Ops agent is part of the Builder, sales and customer service are one helper, and every helper reads the whole memory.

**Read first:** CLAUDE.md; spec.md sections 6 (all), 5.2, 9.1.

**Build:** five agents. Each may read, extract, compare, and draft. Any write, send, or record change goes through the approval gate.
- **Ops:** order confirmation checks; order status. Do not build price watching here. It is a builder template only (spec D24, standing rule 16).
- **Sales:** enquiry intake; quote drafts from current prices (verified facts preferred; employee-provided facts labelled); margin check against the tenant's threshold. Quotes stay drafts until approved.
- **Admin:** document checks; filing proposals; internal reminders; deadline tracking. No external sends.
- **Customer service:** message triage; reply drafts; answers drawn only from the tenant's knowledge base, with a citation to the memory item used. If the answer is not in the knowledge base, say so.
- **Marketing:** campaign briefs and content drafts. No sends.
- Every output records its memory usage (Session 5) and the model, prompt, and workflow versions.
- An admin can pause any agent. A paused agent creates no new items.

**Out of scope:** the strategy agent (Session 8), the builder observer (Session 9).

**Done when:**
- [ ] Each agent runs on synthetic data.
- [ ] A test shows no code path from any agent to a send without approval.
- [ ] The margin check flags a quote below threshold.
- [ ] Customer service answers cite a memory item, or state that the answer is not in the knowledge base (test both).
- [ ] Pausing an agent stops it from creating items (test).

**Handoff:** `docs/handoff/S7.md`

---

## SESSION 8: Strategy agent and onboarding workspace

**Read first:** CLAUDE.md; spec.md sections 6.1, 6.4 (all), 6.2; decisions D11, D20, D21; the brainstorm rules (strategy agent is a grounded brainstorm partner, unverified ideas labelled).

**Build:**
- Strategy agent: reads price history, margin trends, quote win and loss, KPIs, and workflow performance for one tenant only. Outputs are approval items. It cannot act directly.
- Brainstorm mode: every idea is labelled **Unverified** until evidence is attached. Ground ideas in tenant data where possible.
- Business diagram: nodes are departments and workflows, each with one status (Idea, Researched, Proposed, Approved, Active, Paused). Only Active nodes run. Each node links to its evidence. Edits create drafts.
- Strategy chat (text only in this session). Saved state. The user can leave and return to the same state.
- Background research: runs without the user present and posts a summary to the chat when it finishes. Notification channel is an open decision; default to in-app only.
- First-run flow for existing businesses: a single prompt, then the diagram. Build the split view (chat left, diagram right) for desktop, and a separate view for phones.
- The 3D intro animation is **not** built in this session (open decision).
- Idea-to-business intake: built behind the Stage D flag, which stays OFF.
- Use Ledger tokens for colour and type (full styling in Session 11).

**Out of scope:** the 3D intro, any autonomous build from a discovery pass.

**Done when:**
- [ ] A test shows strategy output is an approval item only.
- [ ] A test shows a node in Idea or Proposed status cannot run.
- [ ] A test shows the session resumes with the same chat and diagram after reload.
- [ ] Background research posts a summary (test with a synthetic job).
- [ ] An unverified brainstorm idea displays the Unverified label.
- [ ] The idea-to-business intake is unreachable with its flag OFF (test).

**Handoff:** `docs/handoff/S8.md`

---

## SESSION 9: Builder as observer

> **Removed 6 Nov 2026 (spec D33).** The observer no longer exists; this session is kept for history only.

**Read first:** CLAUDE.md; spec.md sections 7.6, 11A.4 (learning), decision D12.

**Build:** the builder watches every run across all departments and detects:
- Repeated failures
- Repeated low-confidence results (from Jev)
- Margin drops below the tenant's threshold
- Approvals waiting past their deadline
- Connector errors and expired credentials
- Workflows whose outputs staff keep editing (edit rate above a configured level, TBD)
- A rising correction rate on one workflow or field (from Session 5)

For each issue: a plain-English explanation and a proposed fix as a **new draft version**. The observer never edits a live version. Its observations are audited.

**Done when:**
- [ ] A seeded failure produces an explanation and a draft fix (test).
- [ ] The live version is unchanged until the fix is approved (test).
- [ ] The heavy-edit detector fires on a synthetic fixture (test).
- [ ] The correction-rate alert fires on a synthetic fixture (test).
- [ ] Every observation appears in the audit log.

**Handoff:** `docs/handoff/S9.md`

---

## SESSION 10: Evaluation harness

**Read first:** CLAUDE.md; spec.md sections 11.3, 17.5 (M7); decision D9.

**Build:**
- Runner over `fixtures/labelled/` (synthetic until Stage B). Reports extraction precision, recall, and error counts by type.
- Critical fields: price, currency, unit, item, validity dates. Report precision for each.
- Jev calibration: compare predicted confidence with observed accuracy, in buckets.
- Hard cases included: amendments, mid-validity changes, PDF attachments, screenshots, multi-supplier emails, mixed-language messages.
- `config/thresholds.json` with every value set to `TBD`. The build fails when a critical-field precision falls below its threshold. For tests, use a separate test-only config with a low threshold. Do not put test values into `thresholds.json`.
- For generated outputs (quotes, replies, campaigns, strategy notes): a rubric file and a human-label template. No LLM-only grader.

**Done when:**
- [ ] The runner produces a report.
- [ ] A test config with an impossibly high threshold makes the build fail (test).
- [ ] The Jev calibration report is produced.
- [ ] The rubric file and label template exist.
- [ ] `config/thresholds.json` contains only TBD values.

**Handoff:** `docs/handoff/S10.md`

---

## SESSION 11: Web app: shell, Inbox, approval cards

**Read first:** CLAUDE.md; spec.md sections 9.1, 4 (principles 3 and 4), 4.1; `design/tokens.json`.

**Build:**
- Four-tab shell: Inbox, Chat, Business, Settings. Bottom tab bar on phones, left rail on desktop. The layout is proposed; confirm with the founder before building beyond the shell.
- Every screen shows the "early version" badge.
- Use Ledger tokens from `design/tokens.json`. Components must not contain raw hex values. Add a lint rule for this.
- Status tokens (`warning`, amber, grey) are needed but not yet approved. Use the placeholder names `token-warning-TODO` and `token-status-neutral-TODO`, list them in the handoff, and ask.
- Inbox: items from all agents, grouped by money at risk, then deadline. Each row shows the producing agent. Group similar items (for example, many similar items from one counterparty) into one row with an expand option.
- Approval card: one summary line, before and after values, source link, confidence indicator, Approve, Edit, Reject. Details collapsed behind a single control.
- Plain English everywhere. No code shown.
- Strings keyed for en, ms, zh. Ms and zh values are marked `TODO-TRANSLATE` until reviewed by a native speaker.
- Accessibility: keyboard navigation, focus rings, screen-reader labels, text scaling to 200%.

**Out of scope:** keyboard shortcuts, dark mode, the Chat, Business, and Settings content (Session 12).

**Done when:**
- [ ] A tester can approve an order confirmation mismatch item from the Inbox and open its audit trail, without seeing code.
- [ ] A contrast test checks every text and background token pair in the Ledger file against WCAG AA.
- [ ] A key-completeness test checks en, ms, and zh.
- [ ] Layouts are tested at 375px and 1280px wide.
- [ ] No hex value appears outside the tokens file (lint test).

**Handoff:** `docs/handoff/S11.md`

---

## SESSION 12: Web app: Chat, Business, Settings, memory library

**Read first:** CLAUDE.md; spec.md sections 6.4, 7 (all), 9A, 11A.

**Build:**
- **Chat:** routes to the builder or the strategy agent, and shows which agent is handling the request. Ambiguous requests get one clarifying question. Upload button for documents.
- **Business tab:** the diagram with status per node; pause switch per agent; workflow plan, diagram, and version history; one-click rollback.
- **Memory library** (inside the Business tab): documents, facts, and open conflicts, each with trust labels.
- **Settings:** members and roles; approval rules; margin thresholds; connectors; languages; early-version notice; MFA setup for admins.
- Every settings change is audited.

**Out of scope:** Google Drive and WhatsApp connectors (Session 13).

**Done when:**
- [ ] Chat routes a request to the builder and shows the routing (test).
- [ ] Pausing an agent from the Business tab takes effect (test).
- [ ] An upload creates a memory item with a trust label (test).
- [ ] The library lists an open conflict (test).
- [ ] A settings change appears in the audit log (test).

**Handoff:** `docs/handoff/S12.md`

---

## SESSION 13: Integrations (behind flags)

**Read first:** CLAUDE.md; spec.md sections 13.1 and 13.4; the feature-flag list in standing rule 12.

**Build:**
- Email: a forwarding address that ingests into Session 3. Mailbox connection is later.
- Google Drive and Sheets: export and reference. Least-privilege scopes. Any write needs approval.
- WhatsApp Business: code exists behind a flag that stays OFF. No network calls are made while it is off.
- Accounting and e-invoicing: connector stubs behind OFF flags. Calling a stub raises a clear "not in this build" error.
- Connection status and revoke control in Settings. Revoking takes effect immediately.

**Done when:**
- [ ] An email fixture ingests end to end (test).
- [ ] A Drive export works on synthetic data (test).
- [ ] With WhatsApp and accounting flags OFF, a network mock records zero outbound calls (test).
- [ ] Revoking a connection stops its calls (test).

**Handoff:** `docs/handoff/S13.md`

---

## SESSION 13A: Email from any provider (IMAP, OAuth)

Added 5 Nov 2026 (founder). Builds on Session 13, which has connection records and forwarding but no real network client. Run after 13, before 14.

**Read first:** CLAUDE.md; the handoff at docs/handoff/S13.md; spec.md sections 13.1, 13.4, 14.1, 17.2; `integrations/integrations.ts`; `ingestion/pipeline.ts`.

**Founder does before the session (the build cannot):**
- Create a Google OAuth client (consent screen in test mode is enough for pilots; production use of `gmail.readonly` needs Google's verification, which is a separate task).
- Create a Microsoft app registration (Entra ID).
- Put the client IDs and secrets in `.env` (never in the repo) and give the redirect base URL. If these are missing, build everything against mocks and list it in the handoff.

**Build:**
- **Real network client** for the existing `Net` interface, in one file: `fetch` with timeouts, bounded retries, no secrets in logs. Base URLs come from environment variables, defaulting to the hosted services. Add `NET_MODE=offline`: while set, the client refuses every request to a host that is not on an explicit allow-list (a customer's own mail server may be on it). This is the "take everything offline" guard.
- **Credential store:** OAuth tokens and app passwords are encrypted at rest with a key from the environment, are per tenant, and never appear in the audit log, logs, UI, or error messages. Revoking a connection clears its stored credentials and stops polling immediately.
- **OAuth core** (Google and Microsoft): authorisation code with PKCE, a `state` value bound to the tenant and the admin who started it, least-privilege read-only scopes by default, token refresh. Admin only.
- **IMAP reader** for any provider. Sign-in is either an app password or OAuth (XOAUTH2) for Google and Microsoft. Read-only: it never changes flags, deletes, moves, or sends (use non-marking fetches). The admin picks the folders to read. It pulls new messages since a stored cursor, skips duplicates by Message-ID, and passes each message to the existing ingestion pipeline as a message file. Attachments follow the existing path. Each stored value keeps a source reference (provider, folder, message ID).
- **Polling:** a scheduled pull per connection. The interval is a config value marked TBD (placeholder only).
- **Settings:** connect, status, scopes, folders, last pull, error, and revoke, for each mailbox. "Early version" label; string keys in en, ms, zh (ms and zh marked `TODO-TRANSLATE`).
- Forwarding (Session 13) keeps working unchanged.

**Out of scope:** sending email (stays behind `third_party_send`, OFF); real customer mailboxes (spec 17.2 gates); WhatsApp; Gmail API and Microsoft Graph mail (IMAP covers both for now; note any tenant where IMAP is disabled in the handoff); how far back to import history (founder decision, TBD).

**Done when:**
- [ ] A fixture mailbox served by a fake IMAP transport ingests end to end into memory with source references (test).
- [ ] Pulling twice stores each message once (test).
- [ ] The reader issues no command that changes the mailbox (test on the recorded commands).
- [ ] OAuth: wrong or reused `state`, or a state from another tenant, is refused; the token exchange runs against a mocked token endpoint (test).
- [ ] No token or password appears in the audit log, any page, or any error text (test).
- [ ] Revoking stops pulls and clears stored credentials (test).
- [ ] With `NET_MODE=offline`, a request to a host not on the allow-list is refused and none leaves the process (test).
- [ ] Cross-tenant: one tenant's connection, cursor, and credentials cannot be read or used by another (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Record in `docs/decisions.md`:** the IMAP and mail-parsing dependencies, one line each with a reason.

**Handoff:** `docs/handoff/S13A.md`

---

## SESSION 13B: Workplace files and calendar (Google, Microsoft)

Added 5 Nov 2026 (founder). Run after 13A.

**Read first:** CLAUDE.md; docs/handoff/S13A.md; spec.md sections 13.1, 13.2, 13.4; `integrations/integrations.ts`; `memory/memory.ts`.

**Build:**
- A small provider-neutral shape, `FileSource` (list, fetch, changes since a cursor), with one adapter per provider so another can be added later without touching the pipeline. Reuse the OAuth core, credential store, and `Net` from 13A.
- **Google adapter:** Drive (`drive.readonly`; `drive.file` for files the app creates), Docs, Sheets, Calendar (`calendar.readonly`).
- **Microsoft adapter:** OneDrive and SharePoint files, Word and Excel files, Calendar, through Microsoft Graph with read-only scopes.
- **Reference and import:** the admin picks specific files or folders (never a whole-drive crawl). Docs export to text or PDF, Sheets to a spreadsheet file, and the result goes through the existing ingestion pipeline. The source reference is provider, file ID, and revision. A changed file becomes a new version; the old one is kept.
- **Calendar:** events from selected calendars are read into memory as agent-observed facts, each with the event ID as its source. Reading never changes a calendar.
- **Writes** (create or update a Doc or Sheet, create a calendar event, save a file): each is an approval first, then sent once, and only if `third_party_send` is ON. Extend the existing Drive export pattern; do not add a second one.
- Settings: per-provider status, scopes, selected folders and calendars, last sync, revoke. Same labels and string-key rules as 13A.

**Out of scope:** whole-drive or whole-mailbox import; any write without approval; real customer files (spec 17.2); CRM; accounting systems (deferred).

**Done when:**
- [ ] For each provider adapter, a fixture file and a fixture calendar ingest into memory with source references, against mocked APIs (test).
- [ ] Re-syncing an unchanged file adds nothing; a changed file adds a version and keeps the old one (test).
- [ ] Only the selected folders and calendars are read; others are not requested (test on recorded calls).
- [ ] A write cannot be sent until approved, cannot be sent twice, and sends nothing while `third_party_send` is OFF; the mock records zero outbound writes (test).
- [ ] Revoking a provider stops its reads and writes at once (test).
- [ ] Adding a second `FileSource` adapter in a test needs no change to the pipeline (test).
- [ ] Cross-tenant isolation holds for files, cursors, and credentials (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** polling and sync interval; how far back to import; maximum file size; how long sync cursors are kept.

**Handoff:** `docs/handoff/S13B.md`

---

## SESSION 13C: Evidence-first drafting and shadow mode

Added 6 Nov 2026 (founder), made lazier the same day. Run after 13A. Goal: learn the main workflow from what the business already does, then prove the draft by running it beside the people. **The laziness rule (spec 7.7): nobody types, opens or labels anything unless it matters. The only recurring human act is one tap on something already finished.** Every item below is held to it.

**Read first:** CLAUDE.md; docs/handoff/S13A.md; spec.md sections 7.3, 7.6, 7.7 (new), 11A, 17.5; `workflows/builder.ts`, `workflows/main.ts`, `workflows/engine.ts` (practice mode, `startRun`), `observer/observer.ts`, `integrations/mailbox.ts`, `memory/privacy.ts`.

**Build:**
- **Evidence digest** (`workflows/evidence.ts`): from mail and files already ingested, a plain summary of what recurs: who writes in (counts only), what kind of item it is (Jev routing label), what usually follows (a reply, an attachment type, a record change) and how long it takes. Every line cites its source items. Anything the privacy rules withhold is left out, and nothing is read that has not been ingested. No new model decision: grouping uses Jev routing labels and counts.
- **First run: one screen, no interview.** Right after a mailbox is connected, the Builder reads the existing history and shows one page: "This is what I think your business does." At most seven cards, each already marked "Looks right". The admin touches only the ones that are wrong, and can accept the whole page in one tap. A step the evidence cannot support is shown Unconfirmed, not asked about.
- **Silence is a default, not a trap:** an unanswered card keeps the platform's draft and stays marked Unconfirmed. For steps involving money, commitments or identity, Unconfirmed never runs on its own: it waits for a person (approval by default is unchanged).
- **Ask budget:** all questions to a person are batched into one daily digest card list and capped at a small number per person per day (`maxAsksPerDay`, 3 per person per day: founder, 6 Nov 2026; a config value). Questions are about patterns, not instances: the same difference seen many times is one question. Anything over the cap waits for tomorrow, or is dropped if it stops mattering.
- **Shadow mode:** a workflow version runs beside the people. It reuses practice mode (`dry_run`); do not add a second flag. On each real trigger it records what it would do in `shadow_runs`. Nothing is sent, changed, or shown as an approval card. When the matching human action is later seen (a sent message in the same thread from a selected Sent folder, a changed record, a new file), a Jev classification compares them: same, equivalent, different, or no human action seen. **Same and equivalent resolve silently.** Only a genuine difference that repeats becomes one question: Mine is right, Theirs is right, Both are fine. The answer is stored with the pattern.
- **Done by hand is silent.** When an outcome appears with no workflow run, record it and say nothing. Only a repeated pattern produces one offer to the admin: "You did this by hand 8 times. Want me to prepare it?" Coverage is a quiet number for admins. **Never per person:** no screen, query or export may break these numbers down by employee.
- **Shadow report** on the Business page, folded: runs, same, different, none seen, and the measured match rate. No threshold is set (open decision).
- **Transparency:** a plain note in Settings, visible to everyone, saying which mailboxes the business reads and why. Legal review of reading work mailboxes is a Stage B gate (spec 17.2): list it in the handoff, do not guess.

**Out of scope:** acting on any shadow result automatically; employee scoring of any kind; mailboxes that are not connected; real customer data (spec 17.2).

**Done when:**
- [ ] The digest for a synthetic mailbox cites its sources, counts correctly, and leaves out anything the privacy rules withhold (test).
- [ ] The first-run page shows at most seven cards, all preselected, and one tap accepts them all; an unsupported step shows Unconfirmed and asks nothing (test).
- [ ] An unanswered card keeps the draft Unconfirmed; an Unconfirmed money, commitment or identity step never runs on its own (test).
- [ ] No person is asked more than the daily cap; the same difference seen many times is one question (test).
- [ ] In shadow mode nothing is sent, changed or put in an approval card, across a full synthetic run (test).
- [ ] Same and equivalent outcomes resolve with no question; a repeated real difference produces exactly one card (test with a Jev stand-in).
- [ ] An outcome with no run produces no question until the pattern repeats, then exactly one offer (test).
- [ ] No page, query or export shows coverage or match rate per employee (test that scans the views for any profile breakdown).
- [ ] Jev unavailable: comparisons stay open for a person; nothing is guessed (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** the match rate that counts as "ready"; how long to wait for a human action before "none seen"; how far back the evidence digest reads.

**Handoff:** `docs/handoff/S13C.md`

---

## SESSION 13D: Assisted-manual and manual steps with evidence

Added 6 Nov 2026 (founder), made lazier the same day. Run after 13C. Goal: every step has a home. A step that cannot or should not be automatic becomes a task that the platform has already prepared, that closes itself when the work is seen, and that waits for proof otherwise, so the workflow carries on and nothing happens off the books.

**Read first:** CLAUDE.md; docs/handoff/S13C.md; spec.md sections 7.3, 7.7 (new), 9.1; `workflows/definition.ts`, `workflows/engine.ts` (`startRun`, `resumeRun`, `Executors`), `approvals/approvals.ts`, `decisions/jev.ts`, `web/pages.ts` (Inbox cards).

**Build:**
- **Execution mode on a step:** `execution: automatic | assisted | manual`, plus `owner` (a role or a person), `due_in_hours` and `evidence` (a reply email, a file, a photo, a confirmation text, a changed record). These are attributes, not new step types: the eleven step types do not change. Plain words in the diagram: "Prepared for you, you finish it", "You do this step".
- **Where `automatic` is not allowed (founder, 6 Nov 2026):** any step that needs a login, moves money, or touches very high-risk confidential data. A Jev classification on the step decides (needs a login, high risk, fine to automate); if Jev is unsure or down, the step is assisted. Validation, not the model, enforces this.
- **Prepared to the last click.** An assisted step arrives finished: the draft, the data and the page to open are ready. Where the last click is a send, the card is the approval, and one tap sends it (only once `third_party_send` is on; off, it stays a draft). The person never starts from a blank page.
- **It closes itself.** The person just does the work the way they always did (replies from their own mailbox, edits the file). The platform notices through the connected sources and a Jev classification ("does this confirm the step?") and closes the task. If Jev is unsure it asks one yes/no question. An "I did it" button with an upload exists only as a fallback. Accepted evidence is stored with a source reference, then `resumeRun` carries on.
- **Tasks:** an assisted or manual step creates a task (`workflow_tasks`), pauses the run in a waiting state, and shows one Inbox card.
- **Chasers:** an overdue task reminds the owner once, then the admin once, inside the platform. Nothing is sent outside. Intervals are TBD.
- **Skipping:** needs an admin and a reason and is audited. "Done" without evidence is not possible for anyone except an admin override with a reason, also audited.
- **Business page:** a quiet count of open and overdue tasks. No per-person breakdown.

**Out of scope:** sending anything to a third party; automating any step that needs a login; chasers by email or phone; real customer data.

**Done when:**
- [ ] The validator rejects `automatic` for a login, a payment and a bank-detail step, and accepts it for a plain lookup (test with a Jev stand-in); Jev down gives assisted (test).
- [ ] The eleven step types are unchanged; a twelfth is still rejected (test).
- [ ] An assisted step arrives prepared (draft and data present) and pauses the run with exactly one Inbox card (test).
- [ ] A task closes by itself when a matching reply or file is seen, with no button pressed, and the run resumes (test); an unsure match asks one yes/no question (test).
- [ ] A manual step with no evidence cannot be finished; an admin override needs a reason and is audited (test).
- [ ] An overdue task reminds the owner once, then the admin once, and sends nothing outside (test).
- [ ] An employee cannot skip; an admin skip is audited (test).
- [ ] The diagram and plan show the mode in plain words; no internal names appear (test).
- [ ] Cross-tenant: tasks and evidence cannot be read or finished by another tenant (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** reminder intervals; default due times per evidence type.

**Handoff:** `docs/handoff/S13D.md`

---

## SESSION 13E: Page reader for public pages (no logins)

Added 6 Nov 2026 (founder). **Build only when a pilot names a public site it needs** (ponytail: it is speculative until then). Run after 13D. Goal: let a workflow read information from public web pages that need no login, in the cloud, with every value traceable to a stored snapshot. Anything behind a login is handled by Session 13D instead.

**Founder decision (6 Nov 2026):** the browser runs in the cloud, for automatable tasks only. Tasks that need a login, or that touch very high-risk confidential data, stay assisted manual. So this connector holds no credentials, ever.

**Read first:** CLAUDE.md; docs/handoff/S13D.md; spec.md sections 13.1, 13.4, 14.1, D31 (new); `integrations/integrations.ts`, `integrations/net.ts` (the one network client, `NET_MODE=offline`), `extraction/extract.ts`, `memory/privacy.ts`.

**Build:**
- **Connector `web_page`:** read-only. An admin adds the sites it may read (a domain allow-list per organisation; every addition is audited and shown in Settings). Nothing off the list is fetched, including by redirect.
- **Safe fetching, in a sandboxed worker:** no cookies kept, no credentials, no downloads except page text and PDF, size and time limits, a polite rate limit, and protection against the platform being turned on itself (refuse private, loopback and link-local addresses and cloud metadata addresses, and any scheme other than https). The worker returns snapshots through an interface and has no database access. All traffic goes through the existing network client, so `NET_MODE=offline` refuses it.
- **Static first:** read with a plain request and convert to text. Add a headless browser only if a synthetic fixture proves a page needs scripts, and record that dependency decision in `docs/decisions.md`.
- **Login wall:** a page with a password field, or one that redirects to a sign-in, returns "needs a person". The step then falls back to assisted (Session 13D). The connector never fills or submits a form.
- **Snapshot as source:** every read stores a snapshot (text, hash, address, time) as a source document of a new type. Extraction runs on the snapshot with the existing pipeline, so each value cites the address and the snapshot line. Privacy rules apply before anything becomes memory.
- **Workflow use:** a `lookup` step with `connector: web_page`, execution `automatic`. No other step type uses it.
- **Settings:** the allow-list, last read per site, and a plain error per site.

**Out of scope:** logins of any kind, filling or submitting forms, payments, downloads, clicking through scripts, any write to a site. A per-site terms-of-use check is a `[VERIFY]` the founder owns; list it in the handoff.

**Done when:**
- [ ] A fixture page is read, snapshotted and extracted; every value cites the address and a snapshot line (test).
- [ ] Off-list domains, loopback, private and metadata addresses, non-https schemes and redirects off the list are all refused, and nothing leaves (test).
- [ ] A page with a password field or a sign-in redirect returns "needs a person" and the step becomes assisted; the connector never submits a form (test).
- [ ] No cookie or credential is stored anywhere (test that checks the tables).
- [ ] With `NET_MODE=offline` the reader refuses every request (test).
- [ ] Size, time and rate limits hold (test).
- [ ] A snapshot the privacy rules withhold produces no memory item (test).
- [ ] Cross-tenant: one organisation's allow-list and snapshots are invisible to another (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** rate limits per site; snapshot retention; which sites the first pilots need.

**Handoff:** `docs/handoff/S13E.md`

---

## SESSION 13F: Work comes to people (digest and one-tap links)

Added 6 Nov 2026 (founder). Run after 13D. Goal: nobody has to remember to open the app. The one-tap things come to them, and the old way (not looking) stops being the easy way.

**Read first:** CLAUDE.md; docs/handoff/S13D.md; spec.md sections 7.7 (new), 9.1, 9A; `web/pages.ts`, `accounts/accounts.ts` (sessions), `approvals/approvals.ts`, `integrations/net.ts`.

**Build:**
- **Daily digest:** one short page per person, built from their own Inbox: what is waiting, already prepared, each with its one tap. It respects the ask budget from 13C. It is also what the Inbox tab shows first.
- **One-tap links:** each digest item carries a signed, single-use link bound to that person and that one action (approve, done, not this one). It expires, does nothing else, and is audited. **Low-risk only:** a general-tier item that is not money, a commitment or identity. Anything else still needs a normal sign-in; the link opens that item after sign-in.
- **Delivery is email (founder, 6 Nov 2026).** A sender interface with a recording stand-in for tests, and a real sender over SMTP configured by environment variables (listed in `.env.example`). It is off until those are set. It sends only to the business's own staff, never to a client or supplier, and only the digest and nothing else. Push is not built (no native app yet).
- **No per-person league tables:** the digest shows a person their own items only. No screen compares people.

**Out of scope:** choosing or integrating a delivery channel; reply-by-email approvals; anything addressed to a client or supplier.

**Done when:**
- [ ] A person's digest contains only their own items, each with one tap (test).
- [ ] A link works once, for that person and that action only, expires, and is audited; a reused, expired, altered or other-person link is refused (test).
- [ ] A money, commitment or identity item gets no one-tap link and needs sign-in (test).
- [ ] With the sender not configured, nothing is delivered; configured, the digest goes only to active staff of that organisation and to no outside address (test with the recording sender).
- [ ] Cross-tenant: a link from one tenant cannot act in another (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** digest time of day; link expiry; which mail service sends it.

**Handoff:** `docs/handoff/S13F.md`

---

## SESSION 13H: One job record from intake to close

Added 7 Nov 2026 (founder, from the ideal middleman platform). Run after 13G. Goal: a request is one thing from the day it arrives to the day it is closed. Today an enquiry, a quote, an order check and a task are separate objects, so nothing can say "where is this job", measure how long it took, or write a status update from a single record.

**Read first:** CLAUDE.md; docs/handoff/S13G.md; spec.md sections 7.3, 8.2, 9.1, 11A; `agents/sales.ts`, `extraction/confirmation.ts`, `workflows/dispatch.ts`, `workflows/tasks.ts`, `memory/memory.ts`, `tenancy/dal.ts`.

**Build:**
- **A `jobs` table** (tenant-scoped, in the DAL list): reference, client, stage, opened and closed times. **Stages are placeholders** (received, quoted, confirmed, in progress, closed, cancelled) until the founder decides (open decision). Stage names are shown through the tenant glossary, not hard-wired wording.
- **Links, not copies.** A job links to its enquiry, quotes, approvals, order checks, source documents, runs and tasks (`job_links`: kind, ref, source). Every fact on a job points back to its source; there are no orphan values.
- **Mail finds its job.** When mail arrives (13G), **Jev decides** (a typed routing decision) whether it belongs to an open job or starts a new one. If Jev is unsure or down, the message waits as a question in the Inbox (it counts in the ask budget), never a guess. A job reference found in the text is used before asking.
- **History from the audit log.** Opening, linking, a stage change and closing are audit events. Time in each stage and time from intake to close are read from them, not stored twice.
- **Stage moves by evidence.** A stage changes when the platform recorded the thing that justifies it (a quote approved, an order check matched, the last task closed with proof). A person can move a stage; the move is audited. Nothing is called closed without that record.
- **Status updates written from the record.** For a job, the writer drafts a plain update to the client from the job's facts only (the model writes text; it is told so, and any claim in its text gets the plain note). It is a draft in the Inbox for a person to approve. **Nothing is sent** (third-party send stays OFF); the draft is the product in this build.
- **A job page.** One page per job: stage, the linked items in order, what is waiting for whom, the draft update. Plain English, no code. Employees see only jobs they may see.

**Out of scope:** invoicing and accounting (deferred); supplier performance records; any sending to a client or supplier; changing the workflow engine.

**Done when:**
- [ ] A job is created from mail, gets the enquiry, quote and order check linked, and each link shows its source (test).
- [ ] Mail about an existing job attaches to it; when Jev is unsure or unavailable, a question is asked and nothing is attached by a guess (test).
- [ ] Time per stage and intake-to-close are computed from audit events and match a known sequence (test).
- [ ] A stage cannot move without the recorded evidence, except by a person, who is audited; a job cannot be closed with an open task or an unapproved quote (test).
- [ ] A status update is a draft built only from the job's facts, carries the plain note, and nothing is sent (test).
- [ ] Cross-tenant: one tenant cannot read or link another's job (test).
- [ ] No per-person field or screen: a job records who did what only as the existing audit does (test and review).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** stage names and what counts as closed; reference format; how long before a job is called stuck.

**Handoff:** `docs/handoff/S13H.md`

---

## SESSION 13I: Owner view: margin, exceptions, backlog

Added 7 Nov 2026 (founder, from the ideal middleman platform). Run after 13H. Goal: the owner sees margin, exceptions and backlog, not tasks. Staff approve, correct and handle what the system cannot resolve.

**Read first:** CLAUDE.md; docs/handoff/S13H.md; spec.md sections 6.4, 9.1; `web/tab-pages.ts`, `web/operations.ts`, `agents/sales.ts`, `workflows/usage.ts`.

**Build:**
- **An owner section at the top of Business, admins only.** Four parts, each a plain sentence first and a list under it:
  - **Margin:** quoted margin across recent quotes against the threshold, and how many quotes were below it. Realised margin needs invoicing, which is deferred, so it says so and shows no invented figure.
  - **Exceptions:** jobs that need a person for a reason the platform recorded (an order check that did not match, an overdue task, an escalated approval, an ended price used on purpose, a question nobody answered). Each shows the job, the reason and the source, with one tap to open it.
  - **Backlog:** open jobs by stage and by age band.
  - **Speed:** median time from intake to close and jobs closed in the period, with how many jobs it rests on.
- **Honest by default.** Under the minimum number of closed jobs (placeholder), speed and margin trends say "not enough yet" and show no figure. Every number links to the jobs behind it.
- **Team level only.** No screen lists or ranks people, and nothing divides work by person. "Jobs per staff member" is not shown; if the owner wants it, they divide by the headcount they know.
- **Calm.** Exceptions are capped and grouped (one card for many of the same reason), and an empty exceptions list is a good result that is said plainly.
- **Employees** see none of this; their Business page is unchanged.

**Out of scope:** forecasts; supplier performance; charts that need a script; alerts outside the app.

**Done when:**
- [ ] Each part is computed from recorded jobs, quotes and audit events, and matches a known fixture (test).
- [ ] Under the minimum number of closed jobs, no speed or trend figure appears (test).
- [ ] An exception shows its reason and source; a resolved one disappears (test).
- [ ] An employee gets none of it, by page and by direct request (test).
- [ ] No page contains a per-person comparison (test).
- [ ] Cross-tenant: figures never include another tenant's jobs (test).
- [ ] `npm run check` passes; grep for industry terms is clean.

**Open items to record as TBD and ask:** which differences are exceptions; age bands; the minimum number of closed jobs; what counts as an error that reached a client or supplier.

**Handoff:** `docs/handoff/S13I.md`

---

## REVISION to 13H and 13I: a chat for each client, no single main workflow (founder, 8 Nov 2026)

Decided by the founder on 8 Nov 2026 (replaces the proposal of the same day). Why: the Builder can draw any flowchart and the helpers are real agents (S-team), but one chart of the whole business is brittle and hides the judgment work. A business is better organised around its clients.

**Built (S-clients):** a client is a `counterparties` row (type client) with a chat session of its own (`chat_threads.client_id`); the chat list shows clients with their stage, apart from other chats; one stage list for the whole business (an admin sets it; placeholders Received, Quoted, Confirmed, Prepared, Delivered, Paid, Closed); a person moves a stage (audited); an employee sees a client only if they opened it or an admin shared it (`client_access`). The single "main workflow" is gone: no `is_main`, no special Operations chat, no finish gate. A Builder chat builds one workflow a message at a time (the thread keeps its workflow in `chat_threads.workflow_id`); any workflow's newest draft is shadowed beside the people; the first draft from evidence is still made once, by itself, as an ordinary workflow.

**Second decision, same day (S-sessions, simplified later that day):** three tabs (Inbox, Chat, Settings). No per-client workflow, draft or practice mode. In a client session the employee says what they want, the helper shows a preview, and one button does it; the person who handles the client decides (an admin can see and decide everything). Built for quotes, order confirmations, payment reminders and small jobs. The owner view (13I), the stage-list editor, sharing a note with the business and ending a person's access are built. Also small jobs and session notes that only that session reads; no memory of a helper's own. This replaces the default-plan and employee-activation idea, which was built and removed the same day; the database guard on workflow activation is back to admins only. Also built (founder's answers, same day): mail from a client opens or joins a client session by itself; payments are marked by hand with an optional admin check (no Stripe); Sales, Marketing and Admin start jobs from a chat when told to. Not built: sending (off), stage deadlines (founder: fine to leave), and a stage that moves by recorded evidence beyond quotes, confirmations and payments.

**13H changes (client and job record):** the chat list is the main surface. A stage moves by recorded evidence (a quote approved, an order check matched), not only by a person; a stage can have a deadline (open decision); mail finds its client by a Jev decision (unsure: ask in the Inbox, never guess); a new client proposed by the Sales helper is an identity, so a person confirms it. A client chat holds a series of jobs; the list shows the stage of the current open one. The status-update draft is made by a Sales helper task and only drafts.

**13I changes:** exceptions also include "stage deadline passed" and "a rule's timer ran out with no answer". Nothing else changes.

**Rules and helpers:** flowcharts stay for procedures someone wants enforced, small and with timers and approvals; helpers do fuzzy work inside a client's chat and only propose. Money, commitments and exceptions stay with people.

**Next sessions (not started; they need the founder's go and some choices):**
- *Payments:* connect a payment service (the founder suggested Stripe) so "Paid" can be set from a recorded payment, not a person's mark. Needs the provider chosen, a feature flag (OFF), a verified webhook, money handled as a commitment (approval), and keys kept per tenant. Accounting stays deferred.
- *Chasing:* the Sales helper drafts polite payment reminders by email from the client's record. They are drafts for approval; sending stays OFF until third-party send is switched on, and a chase never goes out on its own.
- *Helpers in client chats:* make each helper (Sales, Admin, Marketing, Strategy) start a task from chat, as Research already does.
- *Suggest a rule from repeated work* (built on shadow mode), if the founder wants it.

**Open decisions (record, do not decide):** the stage names and what counts as closed; stage deadlines; whether employees should see all clients by default instead of by sharing; whether Business keeps a purpose beyond rules, helpers, spend and the owner view (13I).

---

## SESSION 14: Release readiness

**Read first:** CLAUDE.md; spec.md sections 17.2, 17.5 (M10), 18, 9A.5.

**Build:**
- Tenant onboarding flow, following spec section 9A.5.
- Customer-facing error messages in plain English, each with a reference ID for support.
- A runbook: setup, incident steps, rollback, and support access (internal ops console access is logged).
- Run the rollback drill in a staging environment with synthetic data. Record it.
- Autonomy ladder: exception-only mode code exists, but no workflow can switch to it unless measured accuracy meets the threshold and an admin approves. Build the check; do not set thresholds.
- `PILOT_CHECKLIST.md`: every Stage B gate from spec section 17.2 listed, **every item unchecked.** The build does not mark any item done.

**Done when:**
- [ ] The rollback drill is recorded in `docs/runbook/rollback-drill.md`.
- [ ] `PILOT_CHECKLIST.md` lists every Stage B gate, all unchecked.
- [ ] A test confirms a workflow cannot enter exception-only mode without the accuracy check and an admin approval.
- [ ] A test confirms no real customer data is accepted by any environment in this build.

**After Session 14:** the build is in Stage A (internal alpha, synthetic data only). Real data stays out until every Stage B gate is cleared and signed off by a person. Accounting, e-invoicing, HR, and portal capture are not started.

**Handoff:** `docs/handoff/S14.md`
