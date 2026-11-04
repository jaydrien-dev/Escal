# Project rules (read at the start of every session)

**Product:** Escal (provisional working name, spec D25). Asia middleman operating platform. Trademark, company-register, and domain checks are pending. Do not use the name in any external-facing text, domain, or app store listing until they clear.

**Delivery:** a web app running on the cloud for now. A native app comes later. Build for the browser first.

**Spec:** `./spec.md` (v0.8). **Build sessions:** `./master.md` (version 0.3, Sessions 0 to 14). Run one session at a time, in order. Read the spec sections listed under "Read first" for that session.

If this file, `spec.md`, or `master.md` conflict, stop and ask. Do not resolve the conflict yourself.

## Scope
- Build the full product in the spec except accounting and HR, which are DEFERRED (spec sections 3.4 and 6.3). Accounting and HR code may exist only behind feature flags that are OFF. Do not build accounting or HR features beyond scaffolding.
- Agents to build: ops, sales/quoting, admin, customer service, marketing, strategy, and the builder (creator and observer).
- Released rough. Polish can wait. Guardrails cannot.
- Price watching is not a built-in Ops behaviour (spec D24). It exists only as a workflow the builder created and a customer approved. Do not build a standing price watcher.
- **Horizontal product (spec D28).** No vertical-specific features, wording, field names, templates, fixtures, or sector rules, in code, tests, docs, or UI. Use generic terms (supplier, client, item, order, price). Industry differences come from the tenant glossary and customer-defined workflows. Before finishing a session, grep for industry terms and remove any you find.

## Non-negotiables
- **Approval by default.** Auto-approval is off unless explicitly enabled per workflow, step, and counterparty.
- **No auto-send.** Nothing goes to a third party without approval in this build.
- **Every extracted value stores a source reference.** No orphan values.
- **Jev is mandatory for all typed decisions:** routing, classification, confidence scoring, memory risk tier. Never use an LLM in place of a Jev decision. If Jev is unavailable, stop and route to a human. If Jev fails accuracy tests, stop and raise it. Do not swap it for an LLM.
- **Generation model:** `claude-sonnet-5-5` only. Routing tasks to other models by difficulty is proposed (D26) and not allowed until decided. Any tier must pass the evaluation harness for its tasks first.
- **No training on customer data in this build.** Build the training fields, dataset snapshot table, and model registry as schema only (spec 11A.6, D27). Write no training code before Stage C. Training is opt-in per organisation, uses derived snapshots only, and never reads raw memory directly.
- **Customers never see code.** Plain-English summaries, step diagrams, and change diffs only.
- **Builder workflows use only these step types:** extract, lookup, compare, compute, draft, route, request_approval, send, update_record, notify, log. Reject anything else. Validate against a schema before a workflow can run.
- **Proposers, not actors.** The builder observer never edits a live workflow version; it proposes drafts. The strategy agent never acts directly; every recommendation is an approval item.
- **Tenant isolation.** Every table, query, file path, and cache key includes `tenant_id`. Keep a test that proves cross-tenant reads fail.
- **Audit log is append-only,** enforced at the database level (no UPDATE or DELETE permissions, plus a trigger).
- **Last-admin rule.** Every organisation has at least one active admin at all times. Enforce it in the service layer and the database. Block removing, suspending, or demoting the last active admin. Recommend two admins; warn when there is only one; never block on it (D16).
- **Accounts:** organisation, profile, and membership. Roles are admin and employee. Profiles are suspended, not deleted. Account changes are audited. Email and password sign-in; MFA for admins.
- **Workflows start in approval mode.** Exception-only mode needs measured accuracy and an admin's approval, and is audited.
- **Shared memory:** documents, facts, and observations. Trust levels are verified, employee-provided, and agent-observed. Money, commitments, and identity always need approval. Corrections supersede; they never overwrite.
- **No real customer data** in the repo or in any environment, except under the Stage B gates in spec section 17.2. Use `fixtures/synthetic/` and `fixtures/labelled/`.
- **No secrets in code.** Use environment variables and a committed `.env.example`.
- **Feature flags default OFF:** accounting, e-invoicing, HR, WhatsApp, any third-party send, and idea-to-business intake (Stage D).
- Stop and ask on any `[VERIFY]`, `[OPEN]`, or `[DEFERRED]` item that blocks work. Do not guess legal, tax, pricing, or threshold values.

## Interface and design
- **Six tabs (founder, 4 Nov 2026):** Inbox, Chat, Business, Memory, Operations, Settings. Bottom tab bar on phones, left rail on desktop. Memory is where everyone searches memory and fixes mistakes. Operations is a read-only picture of the agents, workflows and systems with their real status; it changes nothing.
- **Design tokens:** `design/tokens.json` (the Ledger system, light theme only). Do not change its values in a session that doesn't own them.
- **No raw hex values outside the tokens file.** Components use token references only. Add a lint rule and keep it passing.
- **Status tokens** (`warning`, amber, grey) are not yet approved. Use the placeholder names `token-warning-TODO` and `token-status-neutral-TODO`, list them in the handoff, and ask.
- **Every user-facing screen shows an "early version" label.**
- **UI text** is written in plain English first, with string keys for Bahasa Malaysia (ms) and Mandarin (zh). Translated values are marked `TODO-TRANSLATE` until a native speaker reviews them.
- **Onboarding and strategy workspace:** one chat, plus a status-based business diagram. Nodes are Idea, Researched, Proposed, Approved, Active, or Paused. Only Active nodes run. The 3D intro is not built until decided.

## Working style
- Before each session, state a plan in three bullets. After it, list what was tested and what was not.
- Small commits. Every module ships with tests.
- Record stack and dependency decisions in `docs/decisions.md`, one line each with a reason.
- Write a handoff at `docs/handoff/SN.md` at the end of each session: what was built, what was tested, what was not tested, decisions made, and questions for the founder.
- Do not begin the next session. Stop when the current one's Done-when list passes.
- Do not decide any item in the "Open decisions" list in `master.md`. Record a TBD placeholder and ask.
