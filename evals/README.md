# Evaluation harness (spec 11.3, M7, decision D9)

Measures; never decides. What counts as good enough is a founder decision, so every threshold is `TBD`.

| File | What it does |
|---|---|
| `extraction.ts` | Runs an extraction assist over labelled documents. Precision and recall for each critical field (`value` is the price, plus currency, unit, item, `valid_from`, `valid_to`). Errors by type. How often values are flagged as uncertain. Predictions go through the production source-reference check, so an unsourced value counts as `rejected`. |
| `calibration.ts` | Jev calibration: confidence against observed accuracy in ten buckets, with expected calibration error. Reads decisions a person has labelled (`jev_predictions.human_label`), or the confidence samples from an extraction run. |
| `run.ts` | `npm run evals [-- --dir <dir>] [--thresholds <file>]`. Runs the live assist (needs `ANTHROPIC_API_KEY`). Exit code 1 when a critical-field precision is below its threshold, or a field with a threshold was never measured. |
| `rubric.json`, `human-label-template.json`, `rubric.ts` | Rubric and label sheet for generated outputs (quotes, replies, campaigns, strategy notes). A person grades. `validateLabel` rejects a sheet with no human labeller or a missing answer. There is no model grader. |

Thresholds live in `config/thresholds.json` (all `TBD`, not enforced, listed as not set in the report). Tests use `tests/eval-thresholds.json`. Never put test values in `config/`.

Labelled documents: `fixtures/labelled/` (empty until the spec 17.2 gates clear; see `docs/labelling-plan.md`). The runner also works on `fixtures/synthetic/`, which only exercises the plumbing.
