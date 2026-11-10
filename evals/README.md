# Evaluation harness (spec 11.3, M7, decision D9)

Measures; the bars are the founder's (set 3 Nov 2026, expected to be tuned during testing).

| File | What it does |
|---|---|
| `extraction.ts` | Runs an extraction assist over labelled documents. Precision and recall for each critical field (`value` is the price, plus currency, unit, item, `valid_from`, `valid_to`). Errors by type. How often values are flagged as uncertain. Predictions go through the production source-reference check, so an unsourced value counts as `rejected`. |
| `calibration.ts` | Jev calibration: confidence against observed accuracy in ten buckets, with expected calibration error. Reads decisions a person has labelled (`jev_predictions.human_label`), or the confidence samples from an extraction run. |
| `run.ts` | `npm run evals [-- --dir <dir>] [--thresholds <file>]`. Runs the live assist (needs `OPENROUTER_API_KEY` and `LLM_MODEL`). Exit code 1 when a critical-field precision or recall is below its threshold, a field with a threshold was never measured, or any extraction failed. |
| `routing.ts` | `npm run evals:jev`. Calls the real Jev on synthetic examples for the decisions asked every day: which helper takes a message, build-or-do-the-work for the Builder, who does a workflow step, and whether something may go in memory. Reports accuracy, accuracy when Jev is sure, unsure share and calibration. Examples: `fixtures/synthetic/jev-decisions.json` (labels provisional until a person confirms them). Only measures; the bars are the founder's. Run it after changing any of those questions. |
| `rubric.json`, `human-label-template.json`, `rubric.ts` | Rubric and label sheet for generated outputs (quotes, replies, campaigns, strategy notes). A person grades. `validateLabel` rejects a sheet with no human labeller or a missing answer. There is no model grader. |

Thresholds live in `config/thresholds.json`: 0.99 for price, currency, unit, `valid_from` and `valid_to`; 0.70 for item; the same for precision and recall. A value can be set back to `"TBD"` (not enforced, listed as not set). Tests use `tests/eval-thresholds.json`. Never put test values in `config/`.

Labelled documents: `fixtures/labelled/` (empty until the spec 17.2 gates clear; see `docs/labelling-plan.md`). The runner also works on `fixtures/synthetic/`, which only exercises the plumbing.
