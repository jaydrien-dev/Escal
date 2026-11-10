# Master Spec: Escal, Asia Middleman Operating Platform (provisional name, see D25)

**Status:** Draft v0.9, 6 Nov 2026
**Owner:** Founder
**Release approach:** Rough product, shipped early to design partners, with guardrails. See section 4.1.
**Purpose:** One document covering the full product: vision, customers, principles, architecture, every agent, the builder, approvals, data, compliance, release gates, pricing, go-to-market, risks, and decisions.

Markers used throughout:
- **[VERIFY]**: an assumption or external fact that has not been checked.
- **[OPEN]**: an undecided item.
- **[DEFERRED]**: part of the long-term product, not in the current build.

---

## 0. How to read this

- Sections 1 to 4: what we are building and the rules it must follow.
- Sections 5 to 13: the product (architecture, agents, builder, workflows, approvals, data, integrations).
- Sections 14 to 16: compliance, pricing, go-to-market, competition.
- Sections 17 to 22: release stages, risks, team, open questions, decisions.
- The current build covers everything in this document except accounting and HR, which are **[DEFERRED]** (section 3.4).

---

## 1. Vision

A Polsia-style platform for **middlemen in Asia**, for businesses that already exist, in any industry. Where Polsia starts a new business from an idea, this platform runs the workflows of a business that already has suppliers, customers, staff, and money flowing through it. Every consequential action goes through an approval step.

**Scope:** the platform covers the whole middleman workflow, from enquiry to confirmed order and customer update. Supplier price changes are one input to that workflow, not the product on their own.

Customers already run their businesses. The platform gives them:

1. **Departmental agents** (ops, sales, admin, customer service, marketing, strategy) that handle routine work.
2. **A builder agent** that creates and changes workflows from plain-language requests in the customer's language, and watches every workflow to flag problems.
3. **An approval and audit layer** so every consequential action is reviewed, traceable, and reversible.

**Core promise:** your business runs faster with fewer errors, and you can see and control every change.

### 1.1 Positioning

| Dimension | Polsia (reference) | Us |
|---|---|---|
| Starting point | New business idea | Existing business with live money flows |
| Autonomy | Runs with few human checks | Human approval is the trust mechanism; autonomy is earned per workflow |
| Customer builds | Limited | Customers build workflows through the builder agent |
| Languages | English-first | Bahasa Malaysia, Mandarin, English, and mixed-language input |
| Communication | Email, social | Email, WhatsApp, voice, and file uploads |
| Compliance | Generic | Local tax and data rules **[VERIFY]** |
| Users | Solo founders | Owners, operations managers, staff, accountants |

---

## 2. Problem

Observed in the founder's family businesses; to be validated with outside middlemen.

- **Changing inputs:** supplier and buyer prices change often (for example, a supplier's price list) and arrive by email, portal, WhatsApp, or phone.
- **Manual re-keying:** staff copy each change into spreadsheets, causing delay and errors.
- **Cost of errors:** a wrong price means a wrong quote and lost margin. Errors are found late.
- **Overloaded staff:** too few people for the workload, and hiring is hard.
- **Unreliable process:** knowledge sits in people's heads. Turnover and inconsistent handling cause mistakes. Owners don't trust others' work.
- **Language barrier:** some staff are more comfortable in Bahasa Malaysia, Mandarin, or non-native English.
- **Phone-heavy sales:** the person quoting is also on the phone, so quoting breaks down.
- **Order confirmations** must match the quote and price used. Mismatches are found after the fact.

---

## 3. Target customers

### 3.0 Who counts as a middleman (eligibility)

A business is in scope if it **buys capacity, prices, or stock from someone else and resells it with a margin that changes when the supplier's price changes.**

Businesses that sell only their own time or expertise are **out of scope**.

The product is **horizontal**. It does not target an industry, and no industry is named. Any business that passes the test above is a customer.

Eligibility decides who the product is for.

### 3.1 No vertical focus

The product, its wording, its data fields, its templates, its fixtures, and its sector rules contain nothing specific to one industry (D28). Differences between customers are handled by what the customer defines: the tenant glossary, the workflows the builder creates for them, and their own counterparties and items.

Priority between customers is decided by the pains common to all middlemen: changing supplier prices, manual re-keying, quoting errors, supplier confirmations that do not match the quote, and staff overload (section 2).

### 3.2 Buyers and users

- **Owner / managing director:** buys; cares about cost and margin.
- **Operations manager:** runs the day-to-day; approves changes.
- **Sales and quoting staff:** uses quote and approval flows.
- **Customer service staff:** uses message triage and reply drafts.
- **Accountant:** recommends tools; a sales channel. Not a user in the current build.

### 3.3 Size and geography

- **Size:** SMEs with roughly 5 to 100 staff **[VERIFY through interviews]**.
- **Geography:** Malaysia first. Then Singapore, Indonesia, Thailand, Vietnam, Philippines, China and Hong Kong **[OPEN: order]**.

### 3.4 Non-goals and deferred items

**Deferred (not in the current build):**
- **Accounting:** invoice drafting, reconciliation, payment follow-up, and e-invoicing submission. Reason: tax consequences of errors; needs accountant validation first.
- **HR:** leave, onboarding, and policy Q&A. Reason: sensitive personal data; needs a written data-handling policy first.
- **Portal capture behind a login:** reading supplier portals that need a login. Reason: logins stay with a person (assisted manual, D30). Reading public pages without a login is in the build (D31).

**Not targets:**
- Technical companies and software teams.
- Large enterprises (not in the first 18 months).
- Consumer or B2C products.
- Replacing a full ERP.
- Fully autonomous operation with no review (long-term direction only, after trust is earned).

---

## 4. Product principles

1. **Approval by default.** Any action that changes a record, sends information to a third party, or touches money-related data needs approval, unless the customer has explicitly enabled auto-approval for a specific rule.
2. **Every value has a source.** Each price or number links to the email, document, screenshot, or message it came from.
3. **Plain language, no code.** Customers never see code. They see plain-English descriptions, step diagrams, and change diffs.
4. **Uncertainty goes to a human.** Low-confidence results route to a person, with the reason shown.
5. **Reversible by default.** Versioning and one-click rollback for every workflow.
6. **Language is a first-class input.** Bahasa Malaysia, Mandarin, English, and code-switched messages are handled natively.
7. **Earned autonomy.** Automation level increases per workflow, based on measured accuracy and customer trust (section 18).
8. **Jev decides; the LLM writes.** All typed decisions (routing, classification, confidence scoring) use Jev. The LLM generates text and plans. It never substitutes for a Jev decision.

### 4.1 Rough-product rules

The product is released early and rough. Polish can wait. The following cannot:

- **Rough is allowed in:** interface design, onboarding flow, error messages, speed, number of features, and what the builder can express.
- **Rough is not allowed in:** approval gates, source references, audit logging, tenant isolation, and rollback. These must work before any customer uses the product.
- **No auto-send.** Nothing is sent to a third party without approval in the current build.
- **Real data only under agreement.** Design partners enter real business data only after a signed agreement covers data use, and only after the gates in section 17.2 are cleared.
- **Tell users it is early.** Every screen shows a clear "early version" label. Feedback is one click away.

---

## 5. Architecture overview

```
Channels (email, WhatsApp, upload, voice, web)
        ↓
Ingestion & extraction  →  Canonical data store (tenant-isolated)
        ↓                           ↑
Decision layer (Jev, mandatory) ────┤
        ↓                           │
Reasoning layer (OpenRouter model, LLM_MODEL) ┤
        ↓                           │
Agents (departmental + builder + strategy)
        ↓                           │
Workflow engine  →  Approval gate  →  Audit log
        ↓
Integrations (email, WhatsApp, Drive and Sheets, others later)
        ↓
Observer (builder): watches all runs and proposes fixes
```

### 5.1 Components

- **Channels:** email (forwarding address first, mailbox connection later), WhatsApp Business (behind a flag until API terms and costs are checked **[VERIFY]**), file upload, voice (ElevenLabs), web app.
- **Ingestion and extraction:** parses email, PDF, Excel, images, and screenshots. Normalises output to the canonical schema with a source reference.
- **Decision layer (Jev, mandatory):** typed routing, classification, and confidence scoring. Jev is proprietary (TypeSafe AI, launched 15 Sep 2026) **[VERIFY current SDK and terms]**. Every decision is logged. Jev accuracy must be tested on our own data. If Jev fails those tests, the decision design is revised and re-approved (D9).
- **Reasoning layer (the OpenRouter model set in `LLM_MODEL`):** drafting quotes, replies, campaigns, and strategy notes; explanations; complex extraction; the builder. Routing generation to cheaper models by task difficulty is proposed (D26). Until D26 is decided, the one model set in `LLM_MODEL` is the only generation model.
- **Agents:** departmental agents (section 6), the builder (section 7), and the strategy agent (section 6.1).
- **Workflow engine:** executes only validated, active workflow versions. Deterministic steps and agent steps both allowed; agents act only inside an active workflow.
- **Approval gate and audit log:** section 9.
- **Data store:** per-tenant isolated storage for source documents, price history, workflow definitions, runs, approvals, and audit events.
- **Integrations:** least-privilege connectors (section 13).
- **Internal ops console:** for our team to support customers. Not visible to customers. Access is logged.

### 5.2 Key design decision: agents propose, workflows execute

Agents do not act freely. The builder generates workflow definitions. Those definitions are validated, sandbox-tested, approved by the customer, and then run by the workflow engine. This makes behaviour predictable, auditable, and reversible. **[OPEN: confirm through technical review]**

---

## 6. Departmental agents

> **Changed 6 Nov 2026 (D33).** There are six helpers: Builder (with the Ops work, and a browser for public pages), Sales and service (one helper), Marketing, Admin, Research (with a browser) and Strategy. The Ops, Customer service and Observer agents no longer exist, and every helper reads the whole business memory. Where this section or 7.6 says otherwise, this note wins. What each helper can do is kept in `agents/capabilities.ts`; every workflow step must be handled by at least one helper (or several together), with the Builder coordinating.

Each agent has a defined scope, memory limited to its tenant, a list of allowed actions, and its own approval rules. All agents may read, extract, compare, and draft. Any write, send, or record change goes through the approval gate.

| Agent | Responsibilities | Allowed without approval (default) | Key risks |
|---|---|---|---|
| **Ops** | Order confirmation checks against the quote and price used; order status | Read, extract, compare, draft | Wrong price applied; stale price used; order confirmation mismatch missed |
| **Sales / quoting** | Enquiry intake; quote drafting from current prices; margin check against the tenant's threshold; follow-up drafts | Read, draft | Quote sent with wrong margin; wrong customer |
| **Admin** | Document checks; filing; reminders; deadline tracking; scheduling | Read, draft, internal reminders | Missed deadline; wrong document filed |
| **Customer service** | Inbound message triage; reply drafts; FAQ answers drawn only from the tenant's own knowledge base | Read, draft, internal tagging | Wrong promise made to a client |
| **Marketing** | Campaign briefs; content drafts; lead follow-up drafts | Read, draft. No sends. | Off-brand or non-compliant content |
| **Builder** | Creates and edits workflows from plain-language requests; observes all workflows (section 7) | Draft workflows only | See section 7.6 |

**Price watching is not an Ops built-in (D24).** Watching a supplier's prices for changes exists only when a customer asks the builder to create it. The result is an ordinary workflow: planned in plain English, sandbox-tested, approved, and versioned like any other. Its trigger, "detected price change" (section 8.1), is available to builder-created workflows only. Ops does not run it by default, and no price-watch code path runs unless an active, approved workflow includes it.

### 6.1 Strategy agent

- **Reads:** price history, margin trends, quote win and loss, KPIs, and workflow performance across departments.
- **Produces:** recommendations, such as "this supplier's prices moved up 8% in three weeks; three quotes are now below margin," and draft workflow proposals.
- **Cannot act directly.** Every recommendation is an approval item. Accepting one can create a draft workflow, which then follows the normal builder path.
- **Scope:** one tenant at a time. No cross-tenant analysis, and no benchmarking data shared between customers.

### 6.4 Onboarding and strategy workspace

This is the entry point for new accounts and the home of the strategy agent. It replaces a multi-step wizard with one conversation and one diagram.

**First sign-up**
1. A short 3D intro animation. It can be skipped at any time, respects the device's reduced-motion setting, and never delays the first message **[VERIFY performance on mid-range phones]**.
2. One prompt in the chat: "Tell me about your idea." Text or voice, in any supported language.
3. If the user doesn't have an idea yet, the strategy agent offers a short set of options drawn from market signals. Nothing is built from them until the user picks one.

**After the first message**
- The message bubble moves to the top.
- The chat moves to a panel on the top left.
- A business-structure diagram appears on the right: departments, workflows, and the connections between them.
- On phones, the diagram becomes a separate view the user switches to, not a side panel **[OPEN: mobile layout]**.

**Diagram rules**
- Every node has one status: Idea, Researched, Proposed, Approved, Active, or Paused.
- Only Active nodes run. Nodes marked Idea, Researched, or Proposed are never live.
- Each node links to its evidence: sources, interview notes, or customer data.
- The user can change the structure through chat or by editing nodes. Edits create drafts. They don't change live workflows.

**Leaving and returning**
- Everything is saved: the chat, the diagram, research in progress, and open decisions.
- The user can close the tab and return to the same state.
- When background research finishes, the strategy agent posts a summary in the chat and updates the affected nodes. Email or push notification is optional **[OPEN]**.

**Go or no-go**
- The strategy agent presents a recommendation with its evidence.
- Moving a node from Proposed to Approved needs an explicit human decision.
- Building from an approved node follows the normal builder path, with approvals.

**Internal process, not a wizard**
Intake, desk research, scoring, interview plan, evidence review, go or no-go, then build. These run as the agent's internal work. The user sees them as node statuses and chat messages, not as steps they have to complete in order.

**Scope**
- The diagram and the chat are available to every account. Existing businesses use the diagram to map their departments and workflows.
- The "tell me about your idea" path for new businesses is Stage D. The design is fixed now, so it can be built once the validated core works.

### 6.2 Agent design rules

- Each agent has a named owner in the customer's organisation who is accountable for its approvals.
- Agents share context through the tenant's memory store, not through access to other tenants.
- Any output that could cost money states its confidence and reasons.
- The customer can pause any agent at any time.

### 6.3 Deferred agents

- **Accounting:** [DEFERRED] invoice drafting, reconciliation, e-invoicing submission, payment follow-up. Code may exist behind a feature flag that is off.
- **HR:** [DEFERRED] leave requests, onboarding checklists, policy Q&A. Code may exist behind a feature flag that is off.

---

## 7. Builder agent

The builder has two roles: it **creates** workflows from plain-language requests, and it **observes** every workflow to flag problems (section 7.6).

### 7.1 Creating a workflow

1. **Request:** "Whenever a supplier changes their prices, check the email, update our price sheet, and tell me if any quote is now below margin."
2. **Plan view:** plain-language summary: what triggers it, what data it reads, what it changes, what needs approval, and what it will not do.
3. **Diagram:** a simple step-by-step flow, each step labelled in plain words.
4. **Test run:** runs on synthetic or past data in a sandbox and shows the results.
5. **Activate:** the customer approves. Activation is itself an approval event.
6. **Monitor:** a dashboard shows runs, approvals, errors, and accuracy.
7. **Revise:** the customer asks for changes in chat. The builder creates a new version, shows the change in plain language, and requires re-approval.
8. **Roll back:** any previous version can be restored in one click.

### 7.2 Guardrails

- **Allowed step types only:** extract, lookup, compare, compute, draft, route, request_approval, send, update_record, notify, log, and the flowchart shapes decision, wait, repeat, subprocess, end, note (7 Nov 2026, founder). Customers cannot write arbitrary code. A decision's path is picked by Jev; every repeat has a limit; every path passes an approval before it sends or changes anything; an approval is one admin's decision.
- **Schema validation:** every generated workflow is validated before it can run.
- **Sandbox testing:** no workflow goes live without a test run.
- **Connector scope:** the builder can only use connectors the tenant has authorised, with the granted permissions.
- **Cost limits:** each workflow has a maximum number of model calls and a cost ceiling per run.
- **Dry-run mode:** on by default for any new workflow.
- **Review of risky changes:** any change to money-related steps, external messages, or approval rules needs a named reviewer.

### 7.3 Internal representation vs customer view

- Internally, a workflow is stored as a structured definition, which may be code-like. Customers never see it.
- Customers see the plain-English plan, the diagram, and the change summary.
- Our team can inspect definitions for support and debugging. This access is logged.

### 7.4 Language handling

- Accepts Bahasa Malaysia, Mandarin, English, and mixed input.
- Replies in the customer's chosen language.
- Maintains a tenant glossary of local terms, abbreviations, and slang, which grows from corrections. Glossary changes need human review **[OPEN: glossary governance]**.

### 7.5 Failure modes to design for

- **Ambiguous request:** ask one clarifying question, not ten.
- **Request outside allowed step types:** explain what isn't possible and suggest the nearest allowed option.
- **Conflicting workflows:** show the conflict and ask which to keep.
- **Silent misinterpretation:** mitigated by the mandatory plan view and test run.

### 7.6 Builder as observer

The builder watches every run across all departments and reports:

- Repeated failures or low-confidence results
- Margin drops below threshold
- Approvals waiting past their deadline
- Connector errors and expired credentials
- Workflows whose outputs are being edited heavily by staff (a sign the workflow is wrong)

For each issue, the builder explains the problem in plain language and proposes a fix as a **new draft version** that needs approval. It never edits a live version directly. Its observations are logged in the audit trail.

---

### 7.7 Learning the workflow, shadow mode and assisted steps

Decided 6 Nov 2026 (D29 to D31). **The laziness rule: nobody types, opens or labels anything unless it matters, and the only recurring human act is one tap on something already finished.** The old way is the harder way: the work is waiting and the chores around it are done, so doing it by hand means doing extra. Three ideas, in the order they are built.

- **Evidence first.** Do not interview employees. On connecting a mailbox the Builder reads the history and shows one page of at most seven cards, all preselected as "Looks right"; the admin touches only what is wrong. An unanswered card keeps the draft, marked Unconfirmed, and an Unconfirmed money, commitment or identity step never runs on its own. Questions are batched into a daily digest, capped per person, and about patterns not instances.
- **Shadow mode.** A workflow can run beside the people on real triggers without sending or changing anything, then compare its proposal with what the person did. The measured match rate is the main input to the clone readiness test (thresholds are the founder's, not yet set). Same and equivalent outcomes resolve silently; only a repeated real difference becomes a question. Outside work is detected, not forbidden: an outcome with no run is logged silently, a repeated pattern produces one offer to take it over, and the admin sees a coverage number, never a list of people.
- **Assisted and manual steps.** Every step has a home. A step is automatic, assisted (the agent prepares it, a person finishes it) or manual, with an owner, a due time and the evidence that proves it. A step that needs a login, moves money or touches very high-risk confidential data can never be automatic. The agent prepares the step to the last click, and the task closes itself when the platform sees the work done (a reply, a file, a changed record); a button is only the fallback. A task finishes only with evidence, so the workflow carries on and nothing happens off the books. Work reaches people through a daily digest of one-tap items, so no one has to remember to open the app (by email to the business's own staff, D32).

**Page reader (D31).** The only browsing in the build is the cloud reading of public pages that need no login, from an allow-list, with every value tied to a stored snapshot. It holds no credentials and never fills a form. Anything behind a login is an assisted step.

## 8. Workflow model

### 8.1 Components

- **Trigger:** new email, incoming WhatsApp message, schedule, detected price change, threshold breach (for example, margin below the tenant's set level), or manual start.
- **Steps:** extract, lookup, compare, compute, draft, route (via Jev), request approval, act, notify, log.
- **Per step:** type, inputs, outputs, failure behaviour, and approver role where relevant.
- **Approval gates:** who approves, what they see, and timeout behaviour (escalate to a manager; never auto-approve by default).
- **Versioning:** every change creates a version. The active and previous versions are kept.

### 8.2 Run lifecycle

`triggered → extracted → checked → (approved | rejected | escalated) → acted → logged → closed`

### 8.3 Error handling

- Failed extraction: route to a human with the source and the failure reason.
- Low confidence: route to a human with the proposed result and confidence score.
- Connector failure: retry with backoff, then alert the owner. Never act on partial data.

---

## 9. Approval and audit

### 9.1 Approval card contents

- What is proposed to change, in plain English, with the before and after values
- The source (email, document, screenshot, or message), with a link
- The confidence score and the reason for it
- The workflow and step that generated it
- Suggested action (approve, edit, reject)
- Deadline and escalation path

### 9.2 Roles and delegation

- **Admin:** sets approval rules, margin thresholds, connectors, and roles. Can approve anything. See section 9A.
- **Employee:** approves only the workflows and step types the admin has assigned to them.
- A **Manager** role (approves within a department) may be added later **[OPEN]**.
- Delegation is logged and can be time-limited.

### 9.1A Approval mode: approval-first, exception-only later

- Every workflow starts in approval mode. Staff approve each consequential action.
- A workflow moves to exception-only mode (agents act within limits; staff see exceptions) only after measured accuracy meets the threshold and an admin approves the change. This is the autonomy ladder in section 18.
- Mode changes are audited.

## 9A. Accounts and roles

### 9A.1 Concepts

- **Organisation:** the customer company. Holds name, country, languages, plan, settings, approval rules, and data-processing agreement status.
- **Profile:** a person. Holds name, work email, phone, preferred language, status, and the notice and consent they accepted.
- **Membership:** links one profile to one organisation with a role. In the current build, a profile belongs to one organisation **[OPEN: multi-organisation access for accountants and consultants]**.

### 9A.2 Roles

- **Admin:** manages members, roles, approval rules, margin thresholds, connectors, and billing. Can approve anything.
- **Employee:** works in the departments and workflows assigned by an admin. Approves only what is assigned.

### 9A.3 Rules

1. **At least one active admin, always.** An organisation cannot have zero active admins. This is enforced in the service layer and the database, and tested.
2. **Last-admin protection.** The last active admin cannot be removed, suspended, or demoted. To change them, another admin must first be appointed and accept the role.
3. **Creator becomes first admin.** The person who creates the organisation is its first admin.
4. **Recommended: two admins.** One admin is allowed, but a single person holding all approvals and settings is a continuity risk. The product should warn when an organisation has only one admin **[OPEN: confirm recommendation]**.
5. **Invitations.** Admins invite by email. Invitations expire after a set period **[OPEN: period]**. Invited people accept and set up their profile.
6. **Suspension, not deletion.** Removing a member suspends their profile and revokes their access. Their audit history stays. Deletion on a PDPA request is handled separately and must be reconciled with audit retention **[VERIFY]**.
7. **Tenant isolation.** A profile can only see its own organisation's data. Tests prove cross-organisation access fails.
8. **Everything about accounts is audited.** Invitations, joins, role changes, suspensions, and approval-rule changes are all audit events.

### 9A.4 Sign-in and security

- Email and password to start (decided). MFA required for admins. SSO later **[OPEN: timing]**.
- Session timeout and device logout available to all users.
- Profile data (name, email, phone) is personal data under PDPA. Show a privacy notice and record consent at sign-up **[VERIFY wording]**.

### 9A.5 Onboarding flow

1. Founder or customer creates the organisation and becomes admin.
2. Admin connects the work email (one click with Google or Microsoft). Country, languages, approval rules and margin thresholds are not asked up front: they are asked when first needed, or read from the mail.
3. Admin invites employees and assigns roles and workflows.
4. Each employee accepts the invitation, sets a language, and reads the early-version notice.
5. Admin turns on the first workflow, which starts in approval mode.

### 9.3 Audit log

- Append-only and immutable.
- Records who did what, when, why, and from which source.
- Records the model, prompt, and workflow versions used.
- Exportable for accountants and auditors.
- Retention period **[OPEN: set from PDPA and accounting requirements]**.

### 9.4 Auto-approval rules

- Off by default.
- Can be enabled per workflow, step, counterparty, and value range.
- Every auto-approved action is logged and can be reviewed later.
- Can be turned off at any time.

---

## 10. Core data model

| Entity | Key fields |
|---|---|
| Organisation | id, name, country, plan, languages, settings, approval rules, DPA status |
| Profile | id, name, work email, phone, preferred language, status, notice and consent record |
| Membership | id, profile, organisation, role (admin or employee), status, assigned workflows and steps, delegation |
| Counterparty | id, type (supplier, client), name, terms |
| Price | id, counterparty, item, value, currency, unit (what the value is per), valid-from, valid-to, source reference |
| Price change | id, previous value, new value, detected at, source, status |
| Order confirmation | id, order reference, quote reference, price used, confirmed price, status, source |
| Quote | id, client, items (each: the supplier price it is built on, the markup, and the price quoted to the client), margin, status, approvals |
| Source document | id, type, original file, extracted content, content hash, received at |
| Workflow | id, tenant, name, active version |
| Workflow version | id, workflow, definition, created by, approved by, status |
| Run | id, workflow version, trigger, steps, status, outputs |
| Approval | id, run, step, proposed change, approver, decision, reason, time |
| Strategy recommendation | id, tenant, evidence, recommendation, status |
| Observation | id, tenant, workflow version, issue type, explanation, proposed fix, status |
| Audit event | id, actor, action, entity, before, after, source, model, prompt, and workflow versions, time |
| Integration connection | id, tenant, provider, scopes, status |

---

## 11. Ingestion and extraction

### 11.1 Sources

- Email (forwarding address first, mailbox connection later)
- PDF, Excel, Word, images, and screenshots
- WhatsApp (behind a flag; export as a fallback) **[VERIFY API terms and costs]**
- Manual upload

### 11.2 Approach

- Extract to the canonical schema with per-field confidence.
- Keep the original source attached to every extracted value.
- Use a tenant glossary for abbreviations, local terms, and mixed-language phrases.
- Learn from corrections, with human review of glossary changes.

### 11.3 Accuracy standards

- Start with a labelled test set of **200 or more** real examples, including hard cases: amendments, mid-validity changes, PDF attachments, screenshots, multi-supplier emails, and mixed-language messages.
- Labels are set by someone other than the system's builder.
- Report precision, recall, error types, and how often the system flags its own uncertainty.
- Launch thresholds **[OPEN: set with design partners]**. Example: zero critical errors on the test set, and a stated maximum price for minor errors.

---

## 11A. Shared memory

Shared memory holds what the agents know about the business. Employees upload documents and information. Agents store facts they gather and observations from their tasks. Every item has a trust level, a risk tier, and a history.

### 11A.1 Types and access

- **Documents:** originals with a content hash. Any employee can upload (D22). Visibility follows roles, so restricted documents such as pricing or HR files are visible only to the roles allowed to see them.
- **Facts:** structured values with an entity key (counterparty, item, field), value, currency, and validity dates.
- **Observations:** notes agents write during tasks. Always labelled as proposals.

### 11A.2 Trust levels

- **Verified:** from an original source checked by a person, or approved by one.
- **Employee-provided:** uploaded but not yet checked. Labelled unverified in any output that uses it.
- **Agent-observed:** proposed by an agent. Not used as a fact until a person approves it.

### 11A.3 Risk tiers, decided by Jev (D22)

Every new or changed memory item gets a risk tier from a fixed list of field types:

- **Money:** prices, margins, surcharges
- **Commitments:** validity dates, payment terms, delivery promises
- **Identity:** client and supplier names, contact details, bank details
- **General:** notes, preferences, SOP text

Jev answers a typed question for each item: which tier does this belong to? Low confidence goes to the Inbox.

Default rules:
- Money and commitments always need approval.
- Identity always needs approval.
- General items may be accepted automatically in exception mode only, and any automatic acceptance can be reversed.

Jev classifies items. It never decides on its own that a value is true. Truth comes from the source and a person. Jev's calibration is tested on labelled examples before launch (M7).

### 11A.4 Corrections and updates (D23)

**Corrections**
- When a person edits an agent output, rejects an item, or marks a fact wrong, the system creates a correction event. It records the old value, the new value, a reason, and who made the change.
- Reasons come from a short list: wrong value, wrong source, outdated, wrong entity, other. A free-text note is optional.
- A corrected fact is superseded, not overwritten. The old version stays in history.

**Updates**
- A new document or fact with the same entity key (for example, the same supplier and item) proposes to supersede the current version. The user confirms.
- If the new item's validity starts before the current one's, the system flags it as a conflict.
- Two conflicting items from different employees create a conflict item in the Inbox. Nothing is picked silently.

**Propagation**
- When a fact is corrected or superseded, the system finds past outputs that used the old value, such as quotes, replies, and workflow runs. It lists them in the Inbox as "affected by correction," with a suggested action: requote, resend, or no action.
- Outputs that were already sent are never changed silently. The user decides.

**Learning**
- Correction patterns feed the observer (M6). A rising correction rate on one workflow or field triggers an alert.
- Corrections can suggest glossary entries, but glossary changes still need review.
- Corrections can become labelled test cases for M7, with the person's consent recorded.

**Archiving (founder, 5 Nov 2026)**
- Nothing in memory is deleted. A document, and the facts taken from it, can be archived (status retired): the original and every row stay, the item is no longer used, and an admin can restore it.
- A fact whose end date has passed is not used, but is not changed until an admin archives it.
- The platform proposes what to archive (expired, a copy of an earlier document, or general-tier and unused for a number of days an admin sets) as Inbox cards. A person decides. It never archives money, commitments or identity items on its own.
- Permanent erasure (for example a PDPA request) is a separate, audited, admin-only path **[OPEN: settle with counsel, section 15]**.

### 11A.5 Data

- **Memory item:** id, tenant, type, entity key, field, value, unit, currency, valid from, valid to, trust level, risk tier, source reference, author, status (current, superseded, rejected, conflict, retired), retired reason, supersedes id, created at, approved by.
- **Correction event:** id, memory item, old value, new value, reason code, actor, time, affected outputs.
- **Training eligibility (section 11A.6):** on each memory item, `training_eligible` (yes, no, or unknown) and a consent reference. Default: unknown.
- **Dataset snapshot:** id, tenant, item ids, built at, approvals relied on. Schema only until Stage C.
- **Model registry entry:** id, tenant, base model, base model licence, snapshot ids, evaluation result ids, approver, status (training, evaluating, serving, retired). Schema only until Stage C.

### 11A.6 Training readiness and the long-term model goal (proposed, D27)

**Goal.** Over time, the platform trains a model for each organisation from its own approved, consented memory, and the organisation can keep using that model. Nothing in this section is built before Stage C. The rules here shape the memory design now, so the schema does not block the goal later.

**Rules**
1. **Opt-in per organisation.** An admin opts the organisation in. The opt-in records the notice version and date. It is off by default and can be revoked.
2. **Per-item eligibility.** Restricted documents (pricing, HR) and identity items default to not eligible. Money and commitment items are eligible only in a de-identified, derived form. The exact rule needs a founder and counsel decision **[OPEN]**.
3. **Derived snapshots, never raw.** Training reads only versioned dataset snapshots. A snapshot records its items, the build time, and the approvals it relied on. No training job reads memory directly.
4. **Archiving, erasure and revocation cascade.** Archiving or erasing a document, or revoking opt-in removes its items from future snapshots. Retraining on the remaining data follows on the next cycle. A trained model cannot be proven to have forgotten one item. This must be disclosed in the notice **[VERIFY with counsel]**.
5. **Model registry.** Every trained model records its base model and licence, the snapshots it used, its evaluation results, its approver, and its tenant. A tenant's model serves only that tenant unless the founder and counsel approve otherwise.
6. **Evaluation gate.** A trained model replaces an API call for a task only after it passes the same labelled-set and rubric checks as the API path, for that task, on held-out data from that tenant. Failing models do not serve. Jev decisions are never delegated to a trained model. Jev stays mandatory (D8, D9).
7. **Provider terms first.** Before any training run, confirm that the model provider's terms allow it. Using outputs from a hosted model to train another model may be restricted by the provider's terms **[VERIFY]**.
8. **Delivery to the customer is a separate decision.** Handing a model to the customer needs its own review: the base model's licence, the security of the weights, support, and what happens to the model when the subscription ends **[OPEN]**.

## 12. Voice and multilingual

- **Voice I/O:** ElevenLabs for speech-to-text and text-to-speech **[VERIFY language coverage, latency, and pricing for Bahasa Malaysia, Mandarin, and code-switched speech]**.
- **Language detection:** per message, with a per-user language setting.
- **Agent replies:** in the user's chosen language. Client-facing drafts use the language the client uses.
- **Testing:** real staff speech and messages, including fast speech and code-switching.

---

## 13. Integrations

### 13.1 Current build

- Email (forwarding first, mailbox connection later)
- WhatsApp Business (behind a flag)
- Google Drive and Sheets (export and reference)
- File upload

### 13.2 Near term

- Quote and document generation (Google Docs, Word, PDF)
- Calendar
- Lightweight CRM (may be built in)

### 13.3 Deferred

- Accounting systems (candidates **[VERIFY]**: SQL Accounting, AutoCount, Xero, QuickBooks). Research which Malaysian SMEs use before building.
- E-invoicing submission to the tax authority **[VERIFY requirements]**.
- Bank feeds (read-only first).
- Portal capture behind a login (not planned: assisted manual instead, D30). Public login-free pages are in the build (D31).

### 13.4 Integration principles

- Least-privilege scopes by default.
- Read first; write only with approval.
- Connection status and scopes always visible to the customer.
- Customers can revoke any connection at any time.

---

## 14. Security, privacy, and compliance

### 14.1 Data protection

- **PDPA:** Malaysia's Personal Data Protection Act. Obligations on consent, purpose, retention, security, and cross-border transfer apply. **[VERIFY with a Malaysian lawyer before real data enters the system]**
- **Model providers:** check data-use terms, retention, and region for every provider (OpenRouter and the model hosts it routes to, TypeSafe, ElevenLabs, and others). Confirm customer data is not used for training by default **[VERIFY]**.
- **Tenant isolation:** each customer's data is logically separated, with tests proving it.
- **Encryption:** in transit and at rest.
- **Secrets:** managed securely; never in customer-visible definitions.
- **Least privilege:** for staff and agents.
- **Access logs:** for all internal access to customer data.
- **Backups and recovery:** tested regularly.
- **Incident response:** written plan with customer notification steps **[OPEN]**.
- **Penetration testing:** before paying customers, and before real data from design partners if they are handling sensitive records **[OPEN]**.

### 14.2 Tax and e-invoicing [DEFERRED]

- Malaysia's e-invoicing rollout requires invoices to go through the tax authority's system **[VERIFY current requirements and timelines]**.
- Not in the current build. Any future accounting feature must be validated by an accountant before launch.

### 14.3 HR data [DEFERRED]

- Treated as sensitive personal data.
- Not in the current build. A written data-handling policy is required before any HR feature exists.

### 14.4 Sector rules

- Rules specific to a customer's industry are the customer's to set. None are built into the product. Any needed later is a **[VERIFY]** item.

---

## 15. Pricing and unit economics

### 15.1 Status

**[OPEN]** The founder expects a subscription plus credits. Direction below.

### 15.2 Options

- **A.** Monthly subscription per company, with a set number of agent runs; extra runs as credits.
- **B.** Per-seat subscription with a usage allowance.
- **C.** Flat plans by company size.
- **Not planned:** revenue share. Middleman margins are thin.

### 15.3 Principles

- Price against a measurable saving: hours saved, errors caught, or margin protected.
- The saving should show in the customer's own numbers.
- Early customers will not pay for something that doesn't pay back. Show the saving in the pilot before charging.

### 15.4 Cost drivers

- LLM tokens (OpenRouter model, Jev calls). Proposed D26 would reduce this by routing easier tasks to cheaper models, after each tier passes the evaluation harness for its tasks.
- Extraction and document processing
- Voice minutes (ElevenLabs)
- WhatsApp message fees
- Storage and backups
- Support time (the hidden cost of onboarding)

### 15.5 Targets

- Gross margin **[OPEN]**
- Cost per active customer per month **[OPEN]**
- Onboarding hours per new customer **[OPEN]**: must trend toward near zero.

---

## 16. Go-to-market and competition

### 16.1 Design partners

- Founder's father's business
- Founder's mother's business
- Written terms covering data use, feedback, pricing, exit, and confidentiality **[OPEN: draft agreement]**
- Treat partners as customers, not test subjects. Have outsiders check their results.

### 16.2 Next customers

- 10 to 15 middleman interviews across at least three kinds of business.
- 3 to 5 paid pilots once design partners are stable.
- Referrals from design partners.

### 16.3 Channels

- Accountants, who recommend tools to small businesses
- Industry associations
- WhatsApp and LinkedIn communities for SME owners
- Referrals

### 16.4 Competitive landscape (initial, to be updated)

| Competitor | What they do | Relevance |
|---|---|---|
| Polsia | Autonomous agents that build and run new online businesses. Around 7,600 businesses and a $30M round (self-reported; sources vary). | Reference model; targets new businesses |
| Whale | AI operating system for enterprise operations. $40M Series C. | Adjacent; enterprise focus |
| Respond.io | Messaging, calls, email, and AI agents for mid-market B2C. Kuala Lumpur. $62.5M Series B. | Adjacent; customer messaging |
| Aspire | Business finance platform for SMEs. $321M raised. | Adjacent; finance |
| SMEHero.ai (Aerodyne Group) | Locally hosted agentic AI platform for SMEs in Malaysia. | Direct-adjacent; check depth |
| StoreHub | Automation for retailers and restaurants. | Adjacent; retail |
| Viktor | Agent inside Slack or Teams. | Adjacent; generic |
| Lindy | Agents with 1,000+ integrations. | Adjacent; generic |
| Zilla | Agents plus infrastructure for solo founders. | Adjacent; founder focus |

**Differentiation (hypothesis to test):** approval and audit for margin-sensitive middlemen; plain-language workflow building in Bahasa Malaysia, Mandarin, and English; local compliance. **[OPEN: validate with 10 to 15 interviews]**

---

## 17. Release stages and milestones

The build covers the whole product. Real data is gated separately from building. The founder's plan is to put a rough version in front of users soon. Release gates decide what each user group can do.

### 17.1 Stage A: Internal alpha (build period)

- All agents and the builder run on synthetic fixtures only.
- Founder and one or two testers use the product.
- Exit: the labelled test set runs, the approval and audit flow works end to end, tenant isolation tests pass.

### 17.2 Stage B: Design partner preview (real data gated)

Real data from the two design partners may enter only after all of these are checked:

- PDPA review by a Malaysian lawyer
- Data-processing terms with each model provider (OpenRouter and the model hosts it routes to, TypeSafe, ElevenLabs), reviewed
- Signed design-partner agreement
- Accuracy above the launch threshold on the labelled set
- Approval, audit, and rollback verified in a rollback drill
- Penetration test on the public surface

Before these gates clear, design partners can use the product with synthetic or anonymised data only.

Exit: both partners use it weekly for 30 days; measurable reduction in re-keying time; no critical errors.

### 17.3 Stage C: Early paying customers

- 3 to 5 paid pilots from outside the family, after interviews confirm the problem.
- Pricing is tested on measured savings.
- Exit: 5 paying customers; onboarding time falling with each new customer.

### 17.4 Stage D: Deferred features

- Accounting and e-invoicing (after accountant validation and a tax-rules review)
- HR (after a data-handling policy)
- Portal capture (after feasibility check)
- Expansion beyond Malaysia
- Higher autonomy levels, per customer and per workflow

### 17.5 Milestone list for the build

| Milestone | Scope |
|---|---|
| M0 | Scaffold, tenancy, feature flags (all off by default), append-only audit storage, cross-tenant test |
| M1 | Data model, approval service, approval cards, audit events with version tracking |
| M2 | Ingestion (email, PDF, Excel, images); extraction with source references; tenant glossary; order confirmation extraction and checks |
| M3 | Jev decision layer: typed routing, confidence logging, low-confidence escalation |
| M4 | Departmental agents: ops, sales, admin, customer service, marketing; strategy agent (recommendations only) |
| M5 | Workflow engine; builder (creation path): plan view, diagram, sandbox test, versioning, rollback |
| M6 | Builder as observer: issue detection, plain-language explanations, draft fixes requiring approval |
| M7 | Evaluation harness: extraction accuracy, Jev calibration, rubric-based checks for generated drafts |
| M8 | Web app: approval queue, cards, price history, audit viewer, workflow views, builder chat, department dashboards, early-version labels, English strings with BM and Mandarin keys |
| M9 | Integrations: email, Google Drive and Sheets export; WhatsApp behind a flag |
| M10 | Release readiness: onboarding flow, error reporting, runbook, rollback drill, PILOT_CHECKLIST.md (human sign-offs, none marked done by the build) |

**Not in the build:** accounting, e-invoicing, HR, portal capture behind a login.

---

## 18. Autonomy ladder

| Level | Behaviour | Typical use |
|---|---|---|
| 0 | Suggest only; no action | Starting point for new workflows |
| 1 | Drafts every action; human approves each one | Quotes, client messages, price changes |
| 2 | Auto-approves low-risk, defined actions, with undo | Internal reminders and updates |
| 3 | Acts within defined limits; reports afterwards | Mature, stable, high-accuracy workflows |

- Every workflow starts at Level 1.
- Moving up requires measured accuracy, a set number of clean runs, and the owner's explicit approval.
- Any workflow can drop a level after an error.

---

## 19. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Scope creep: a full build of many agents | Delay; nothing reaches users | Milestones M0 to M10 in order; each milestone must work before the next |
| Rough product damages trust with design partners | Partners stop using it; reputational damage | Rough-product rules (4.1); early-version labels; approval and audit fully working; partners told what is rough |
| Real data goes in before gates clear | Legal exposure; loss of trust | Stage B gates (17.2); synthetic data until cleared |
| Services trap through onboarding | Low margin; founder becomes consultant | Measure onboarding hours; templates; builder handles setup |
| Jev accuracy or vendor dependency | Wrong routing or decisions | Test on own data; revise design if it fails (D9); keep an abstraction layer |
| Model provider cost or dependency | Margin squeeze; outage | Cost tracking; keep a second provider option |
| Data protection breach | Legal and reputational damage | Section 14; tenant isolation tests; penetration test |
| One silent error destroys trust | Churn | Approval by default; audit trail; error reporting to customers |
| Builder-generated workflows are hard to debug | Support burden | Plan view; test runs; internal inspection tools; observer |
| Strategy agent gives confident wrong advice | Bad decisions | Recommendations only; evidence shown; approval required |
| Single-founder capacity | Slow delivery; burnout | Hire first engineer early; prioritise ruthlessly |
| Incumbent adds a middleman module | Loss of differentiation | Speed; depth in middleman workflows; partnerships |
| Design partners over-fit the product | Works only for two businesses | 10+ interviews; outside pilots |
| Non-English labelling quality | Wrong extraction for some staff | Language-specific test sets; glossary review |
| Customers don't pay for measurable savings | No revenue | Measure savings in pilot; price after proof |

---

## 20. Team needs

- **Founder:** product, customer development, business lead
- **Engineer 1:** platform, workflow engine, integrations (hire early)
- **Engineer 2 or ML engineer:** extraction, Jev and LLM evaluation
- **Designer (part-time):** plain-language builder UI and approval cards
- **Compliance advisor (external):** PDPA, contracts, data-processing terms; needed before Stage B
- **Customer success:** after 5 paying customers
- **Sales:** after product-market fit signals

**[OPEN]** Co-founder decision: sales or engineering?

---

## 21. Open questions

1. Which country is first after Malaysia, and in what order?
2. Which accounting systems do Malaysian SMEs use most? **[DEFERRED, VERIFY]**
3. What is the exact PDPA scope for model providers, and what consent wording is needed? **[VERIFY]**
4. Current e-invoicing requirements and timelines for the target customers **[DEFERRED, VERIFY]**
5. Pricing model: A, B, or C? Target margins?
6. Launch accuracy thresholds for extraction and quoting?
7. Which WhatsApp access route is viable (API terms, costs)?
8. Portal capture: decided 6 Nov 2026 (D31). Public login-free pages only, in the cloud. Anything needing a login is assisted manual. Per-site terms of use remain a **[VERIFY]**.
9. Who signs off on labels for accuracy testing?
10. Co-founder: yes or no, and for which role?
11. Audit log retention period?
12. How is the tenant glossary governed?
13. Design partner agreement terms, including data return and deletion on exit?
14. Penetration test: required before Stage B, or only before paying customers?

---

## 22. Decision log

| # | Decision | Status | Date |
|---|---|---|---|
| D1 | Target middleman SMEs in Asia, Malaysia first | Decided | 30 Oct 2026 |
| D2 | Approval by default for consequential actions | Decided | 30 Oct 2026 |
| D3 | Agents propose; workflow engine executes validated definitions | Proposed | 30 Oct 2026 |
| D4 | No revenue-share pricing | Proposed | 30 Oct 2026 |
| D5 | Accounting deferred; not in the current build | Decided | 31 Oct 2026 (changed from Phase 3) |
| D6 | HR deferred; not in the current build | Decided | 31 Oct 2026 (changed from Phase 4) |
| D7 | Customers never see code; plain-language view only | Decided | 30 Oct 2026 |
| D8 | Jev is mandatory for all typed decisions; the LLM generates text and plans only | Decided | 30 Oct 2026 |
| D9 | If Jev fails accuracy tests, the decision design is revised and re-approved, not silently swapped for an LLM | Decided | 30 Oct 2026 |
| D10 | Build the full product now (all agents except accounting and HR), released rough | Decided | 31 Oct 2026 |
| D11 | Strategy agent included; recommendations only, no direct action | Decided | 31 Oct 2026 |
| D12 | Builder includes an observer role; it proposes changes as drafts and never edits live versions | Decided | 31 Oct 2026 |
| D13 | Real data is gated by Stage B conditions, regardless of how rough the product is | Decided | 31 Oct 2026 |
| D14 | Approval-first start; workflows move to exception-only mode only after measured accuracy and admin approval (option B) | Decided | 31 Oct 2026 |
| D15 | Account model: organisation, profile, and membership; roles are admin and employee; at least one active admin always | Decided | 31 Oct 2026 |
| D16 | Recommend two admins per organisation; product warns when there is only one | Proposed | 31 Oct 2026 |
| D17 | Sign-in is email and password to start, with MFA for admins; SSO later | Decided | 31 Oct 2026 |
| D18 | Positioning: a Polsia-style platform for middlemen in Asia, for existing businesses, with approvals. Scope is the whole middleman workflow, with price changes as one input, not the lead product | Decided | 31 Oct 2026 |
| D19 | Eligibility: a business is a middleman if it buys capacity, prices, or stock and resells with a margin that changes with supplier prices. Service businesses that sell only their own time are out of scope. The industry list in section 3.0 was removed under D28 | Decided | 31 Oct 2026 |
| D20 | Onboarding and strategy workspace: one chat, a status-based business diagram on the right, resumable sessions. Replaces a multi-step wizard (section 6.4) | Decided | 31 Oct 2026 |
| D21 | Idea-to-business is a Stage D feature. Discovery runs in the background and nothing is built without a human go decision | Decided | 31 Oct 2026 |
| D22 | Shared memory: any employee can upload documents. Jev assigns a risk tier to each memory item. Money, commitments, and identity always need approval | Decided | 1 Nov 2026 |
| D23 | Corrections supersede facts, never overwrite them. Past outputs affected by a correction are listed in the Inbox for a human decision | Decided | 1 Nov 2026 |
| D24 | Price watching is not a built-in Ops behaviour. It exists only when the builder creates it as a workflow through the normal plan, test, and approval path | Decided | 1 Nov 2026 |
| D25 | Provisional product name: Escal. Trademark, company-register, and domain checks are still pending before any external use | Decided (provisional) | 1 Nov 2026 |
| D26 | Route generation tasks to different models by difficulty to cut API cost. Difficulty is a Jev typed decision. A tier serves a task only after it passes the evaluation harness for that task. Until decided, `LLM_MODEL` only (standing rule 4) | Proposed | 1 Nov 2026 |
| D27 | Long-term goal: a per-organisation model trained from consented, approved memory, delivered to the customer after review. Built no earlier than Stage C; memory schema carries the training fields now (section 11A.6) | Proposed | 1 Nov 2026 |
| D28 | The product is horizontal: no vertical-specific features, wording, fields, templates, fixtures, segment priorities, or sector rules anywhere (spec, master.md, code). Replaces the industry list and segment table that D19 referred to | Decided | 2 Nov 2026 |
| D29 | Learn the workflow from evidence, not interviews: the Builder drafts from what the business already does and people react (Yes, Change, Not sure). Shadow mode runs a workflow beside the people, compares, and feeds the clone readiness test. Outside work is logged as done by hand; coverage is shown to admins, never per person | Decided | 6 Nov 2026 |
| D30 | Every step is automatic, assisted or manual, with an owner and the evidence that proves it. Steps that need a login, move money or touch very high-risk confidential data are never automatic. A task finishes only with evidence | Decided | 6 Nov 2026 |
| D31 | The browser runs in the cloud, for automatable tasks only, and only reads public pages that need no login, from an allow-list, with a stored snapshot behind every value. It holds no credentials and submits nothing. Replaces the deferred portal capture item | Decided | 6 Nov 2026 |
| D33 | Six helpers: Builder (absorbs Ops, own browser), Sales and service (one), Marketing, Admin, Research (own browser, any public page), Strategy. No observer. Every helper reads the whole business memory. Every workflow step has at least one helper and is within what the platform can do, else it is a person's step | Decided | 6 Nov 2026 |
| D32 | The daily digest of one-tap items goes out by email, to the business's own staff only. Each person is asked at most 3 questions a day | Decided | 6 Nov 2026 |

---

## Appendix A: Glossary

- **Middleman:** a business between a supplier and a buyer, earning margin on the difference.
- **Price change:** a change to a supplier's price (for example, a supplier's updated price list).
- **Order confirmation:** a supplier's confirmation of an order. Checked against the quote and price used.
- **Design partner:** an early customer who gives feedback and tests the product under agreed terms.
- **Decision model (Jev):** a model that returns a typed answer and a probability, not free text.
- **Approval gate:** a checkpoint where a named person must approve before an action happens.
- **Workflow:** a set of triggers and steps the platform runs for a customer.
- **Builder agent:** creates workflows from plain-language requests and observes all workflows.
- **Strategy agent:** reads performance data and recommends changes; cannot act directly.
- **PDPA:** Malaysia's Personal Data Protection Act.
- **E-invoicing:** submitting invoices to the tax authority's system **[DEFERRED, VERIFY]**.
- **Rough product:** an early version with limited polish but full guardrails.

---

## Appendix B: Sources used for this draft

- Polsia coverage from news articles, directories, and GitHub listings. Figures are self-reported and inconsistent; not verified against Polsia's own pages.
- Jev descriptions from TypeSafe AI and independent analysis (launch 15 Sep 2026; accuracy concerns reported).
- Southeast Asian competitor summaries from aggregator sites. Funding figures vary; verify against company announcements.

Everything marked **[VERIFY]** must be checked before it is relied on.
