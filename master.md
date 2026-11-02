# Build Sessions: Escal, Asia Middleman Platform (provisional name, spec D25)

**Version:** 0.3, 1 Nov 2026
**Companions in the repo:** `CLAUDE.md` (standing rules), `spec.md` (product spec, v0.8), `design/tokens.json` (Ledger design tokens), `docs/handoff/` (session handoffs, created in Session 0)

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
| 14 | Release readiness | 17.2, 17.5 (M10), 18 | all |

---

## Standing rules (every session)

1. **Approval by default.** Any change to a record, any message to a third party, and any money-related change needs approval. Auto-approval is off. Exception-only mode is locked behind measured accuracy and an admin's approval.
2. **No auto-send.** Nothing leaves the system to a third party without approval in this build.
3. **Jev decides; the LLM writes.** Every typed decision (routing, classification, confidence scoring, memory risk tier) goes through the Jev module. No LLM call may substitute for a Jev decision. If Jev is unavailable, stop the workflow and route to a human.
4. **Generation model:** `claude-sonnet-5-5` only.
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
- Interface layout: the four-tab design (Inbox, Chat, Business, Settings) is proposed, not yet confirmed
- Ledger token additions: `warning` and status tokens (amber, grey) are needed but not yet approved
- 3D intro animation: do not build until decided
- Mobile layout of the business diagram
- Notification channel for background research (email, push, or none)
- WhatsApp access route and API terms
- Penetration test timing
- Keyboard shortcuts: optional, after the first pilot
- Model routing by difficulty (D26): needs an evaluation per model tier before any task moves off `claude-sonnet-5-5`
- Per-organisation trained models and their delivery to customers (D27): not before Stage C; needs counsel review and provider terms check
- Whether a model may train on money and commitment items, even in derived form (spec 11A.6, rule 2)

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
- Extraction assist uses `claude-sonnet-5-5`. Per-field confidence scores come from the Jev module (Session 4). Until then, mark confidence as `pending` and do not route on it.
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
- Deleting a document removes the facts derived from it. The audit log records the deletion.
- Agent-observed items are not used as facts until a person approves them.

**Done when:**
- [ ] Tests: supersession does not overwrite history.
- [ ] Tests: conflicting items create an Inbox conflict item.
- [ ] Tests: a sent output is not changed when its fact is corrected.
- [ ] Tests: an agent observation is not used as a fact before approval.
- [ ] Tests: deleting a document removes its derived facts and logs the deletion.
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
- The builder uses `claude-sonnet-5-5` to draft the definition. Validation is deterministic, not done by the LLM.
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
