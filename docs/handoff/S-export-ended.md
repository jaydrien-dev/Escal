# Handoff: take-your-data export, ended prices stop a quote (7 Nov 2026)

## Built
- **Export:** Settings > "Take your data with you" (admin with two-step sign-in only). One JSON file: memory, prices, quotes, workflows and versions, approvals, runs, chats, tasks, glossary, privacy rules and the full audit history. Left out: sign-in details, connection secrets, invite and link tokens, original uploaded files (the text read from them is in), and memory a privacy rule keeps out. The download is audited by count only (`export.created`). Code: `tenancy/export.ts`.
- **Ended price:** `draftQuote` now stops with "ended on D. Update the price, or say you accept the old one." unless the line sets `acceptEnded`. If accepted, the warning stays, the audit records it, and the approval card suggests Edit, not Approve.
- `master.md`: Sessions 13H (one job record) and 13I (owner view) written up, with open decisions added. Nothing built for them.
- `docs/future-ideas.md`: price age flag, supplier performance, zip export.

## Tested
New export test (admin gets the file, employee refused, secrets absent, audit by count) and the changed ended-price test. Lint, typecheck and 297 tests pass.

## Not tested
The download in a browser; very large organisations (the file is built in memory).

## For the founder
- Price age needs a `confirmed_at` column and an age you choose; I did not guess one.
- `draftQuote` has no caller outside tests yet, so `acceptEnded` has no screen. When quotes are made from the chat or a workflow, that is where the choice is shown.
- The `master.md` header still says version 0.5 because CLAUDE.md names it; say if you want it bumped.
