# The Builder helper removed (17 Nov 2026)

Founder: "delete the builder agent".

## Done
- `AGENTS` is six roles. Ops work (confirmation check, order status) is Sales'; Admin leads workflow steps nobody else is chosen for and owns drafter output; the failed-jobs check is the Admin's.
- Removed: Builder chat (`buildInThread`, `splitParts`, `BUILDER_KIND`, the route option), its Jev labelled suite (`builder_kind`) and routing example, strings, icon, style, `tests/builder-honest.test.ts`.
- Migration "the Builder helper is removed": moves chats, messages and outputs to the Admin, then re-adds the three CHECK constraints without 'builder'.
- Kept: the workflow engine, drafter, step types, Business/Operations pages. Nothing in Chat can create a workflow now; if wanted again it needs a way in (a Chat route to the drafter, or a form).

## Tested
Type check and lint clean (one old unused type in tests/accounting.test.ts is not from this change). Full suite run; see the result in the message that reported this. NOT tested: the migration against a database that already holds Builder rows (the test databases start empty); `npm run evals:jev` for the changed route question.

## Questions for the founder
1. Workflows can no longer be created from Chat. Is that what you want, or should Admin take that job (a Chat route to the drafter)?
2. Old documents (master.md, spec.md) still describe the Builder; say if I should rewrite them.
