# The workflow engine removed (17 Nov 2026)

Founder: "just clean it entirely. only keep the minimal approvals."

## Removed
- `workflows/` (builder, definition, design, dispatch, engine, evidence, execution, places, shadow, tasks), `ops/rollback-drill.ts` and `npm run drill`, `web/operations.ts`.
- Approvals: workflow, mode, trust meter, activation, auto-approval rules, step types and per-employee assignment (`assign`, `visibleAssignments`, `STEP_TYPES`).
- Inbox: workflow task cards and the three one-tap "work" questions; the email's task line and "is this the work" link; the owner view's overdue-tasks line; the onboarding step "turn on your first workflow".
- Strategy diagram: workflow nodes and `runNode`. Jev: the "execution" question and its labelled suite. The standing check "routines ready to run on their own".
- Mail arrival no longer starts workflow runs, shadow runs or task watching; ChatDeps and MailDeps have no drafter.
- Tests: shadow, tasks, workflows, dispatch, flowchart, trust (deleted); approvals, capabilities (rewritten); web, web12, strategy, digest, rhythm, memory, privacy, jev, webpage, accounts, honesty, release, llm and about 20 others (edited).

## Kept
The spend ceiling (`config/usage.ts`), approvals as plain cards with delegation and escalation, the helpers' hidden per-helper pause (`gate`), the old workflow tables in the database (dormant).

## Tested
tsc and eslint clean; full test run (result in the message that reported this). NOT tested: an existing database that holds old workflow data (the test databases start empty), the migration on a real long-lived database, and the evals (`npm run evals:jev` was not re-run after removing the execution suite; no other question changed).

## Consequences to know
- An employee can now decide only: the clients they handle (quotes, messages), what is delegated to them, and what is escalated to them. Before, an admin could assign a workflow and a step type to let them decide general cards. Say if that should come back in a simpler form.
- The Business page shows the diagram, helper pause switches, the team and the standing checks; "Rules" (running workflows) is gone.
- master.md Sessions 6, 7, 9, 13C, 13D, 13G, 13H describe removed code; a note was added at the top of Sessions 20 to 29.

## Questions for the founder
1. Drop the dormant workflow tables from the database later (only safe once no old database matters)?
2. Rewrite spec.md and the rest of master.md to match, or leave them as history?
