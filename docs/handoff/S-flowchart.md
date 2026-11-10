# Handoff: flowchart steps, repeating steps, one-admin approval (7 Nov 2026)

## Built
- **Approval is one admin.** The Builder is told so, and the checker refuses a step that promises two or more approvers ("Get 2 senior managers to approve", "Both directors must sign off", "Committee approval") with a plain reason, so the Builder's one retry rewrites it.
- **Six new step types** (founder: "all the types used in common flowcharts"), each one the engine really runs:
  - `decision` (the diamond): 2 to 6 plain conditions, each leading to a later step. **Jev picks the path** (a typed classification, never the model). Unsure or down: the run stops for a person.
  - `wait`: pauses a run for 1 minute to 30 days.
  - `repeat`: waits, goes back to an earlier step, at most N times (always set, max 50), and may stop early when a condition holds (decided by Jev). If it is still not so after the last time, a person is asked.
  - `subprocess`: runs another workflow by name and waits for it; a child that cannot run, or stops, stops the parent for a person. Depth limit 3; a workflow cannot run itself.
  - `end`: stops the run (closed, with its label as the result). `note`: a comment for readers, does nothing.
  - Shapes covered by existing parts: terminator = trigger and `end`; process = the 11 working steps; input/output, document and data store = `extract`, `draft`, `lookup`, `update_record`; manual operation or input = assisted and manual steps; connector and merge = a path that runs on into the joining step.
- **Path checks** (`workflows/definition.ts`): every step is reachable (notes aside); a decision leads only forward; a repeat goes back only; every repeat is limited; and **nothing that sends or changes a record can be reached on any path that skipped an approval**. Each time round a loop needs a fresh approval at run time too.
- **The engine follows paths** (`workflows/engine.ts`): a pointer loop instead of a straight list; a test run follows each decision's first path; a safety net of 200 steps per run.
- **A sweep every minute** (`sweepRuns`, started in `web/server.ts`) carries on runs whose wait is over.
- The plan says "How it flows" and the canvas shows "If X, go to step N", "Waits 90 minutes", "Goes back to step 3 ... at most 3 times".
- CLAUDE.md and spec.md now list the new types. This changes a rule you wrote; you asked for it, and I recorded it in `docs/decisions.md`.

## Found on the way (fixed)
After someone approved the card for a run's approval step, **nothing carried the run on**. Only a finished task did. The new sweep resumes any run whose approval was decided (test: "Nothing pushed the run along").

## Tested
`tests/flowchart.test.ts`, 8 tests: the checker accepts sound paths and refuses unreachable steps, backward jumps, unlimited repeats and a path round an approval; one-admin approval; plan and diagram wording; a choice follows Jev's pick and an unsure Jev stops; a wait is real and the sweep resumes it; a repeat is limited and ends early on a condition; each loop needs a fresh approval; a workflow runs another and a missing one stops the parent. Existing tests updated where they pinned the count of 11 step types or the exact list of platform executors. Lint, typecheck and all tests pass.

## Not built, and why
- **Parallel paths (fork and join).** Two paths running at the same time need a run to hold several positions at once; the engine and the run record hold one. Today the nearest is steps in order, or a Notify to tell others.
- **Two named approvers.** One admin only, as you decided.
- **A drawn diagram.** The canvas is still a numbered list with "go to step N" lines, not boxes and arrows.

## Not tested
The sweep timer itself over real minutes (the function is tested with set times); the Builder model producing these shapes from a real message (needs a live run); how the new lines look in a browser.

## For the founder
- Placeholders: 200 steps per run, nesting 3, sweep every minute.
- A decision with no clear answer from Jev stops the run and asks a person, by design. The first time you run one for real, expect that card.
