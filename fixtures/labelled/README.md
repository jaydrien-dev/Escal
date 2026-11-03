See `docs/labelling-plan.md`. Empty until the spec 17.2 gates clear.

Format (read by `evals/run.ts`): a document (`.eml`, `.pdf`, `.xlsx`, `.png`, `.jpg`, `.txt`) next to `<document>.expected.json`, the records a correct extraction returns, in the same shape as `fixtures/synthetic/*.expected.json`. Leave out any field the document does not state.
