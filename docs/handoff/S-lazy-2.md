# Handoff: second lazy pass (6 Nov 2026)

## Built
- Workflow approvals had no bulk path (memory did). A group of similar Inbox cards now has "Approve all N in one tap", only when every card is a plain record step (`update_record`, `log`, `lookup`, `compare`, `compute`, `extract`), has no money at risk and no currency, and Jev is confident. `bulkSafe` in `web/inbox.ts`.
- `POST /approvals/approve-group` re-checks each item and approves it on its own through `approve()`, so the role check, MFA rule and audit entry per item are unchanged. Anything unsafe or already decided is skipped.

## Tested
`tests/web.test.ts` covers the safety rule (send, activation, money, currency, low or pending confidence all refuse). Lint, typecheck and 293 tests pass.

## Not tested
The button in a browser, and the route over HTTP (the rule is unit-tested; the loop is thin).

## For the founder
- The step-type allowlist and "no currency" guard are my choice, not yet in the spec. Say if commitments or identity can show up inside those steps; I would then tighten it.
- ms and zh strings are `TODO-TRANSLATE`.
