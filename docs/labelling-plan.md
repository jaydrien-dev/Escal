# Labelled test set: plan

Why: extraction accuracy (spec 11.3) means nothing until it is measured on real examples labelled by someone other than the builder. The synthetic fixtures prove the plumbing and the source rule only. This set is needed by Session 10 (evals) and for the Stage B gate "accuracy above the launch threshold on the labelled set" (spec 17.2).

## Status
Nothing is labelled. No real data is allowed in the repo or any environment until the spec 17.2 gates clear. `fixtures/labelled/` is empty on purpose.

## For the founder to start now (no code needed)
1. Start the spec 17.2 gates: PDPA review, data-processing terms with each model provider, the signed design-partner agreement. These take calendar time and decide when real examples can be used.
2. Ask a lawyer whether **anonymised** real documents may be used for labelling before the gates clear (spec 17.2 allows synthetic or anonymised data). **[VERIFY]**
3. Name the labellers. They must not be the builder. Best: the design partners' own staff, who know what a correct price looks like. Two people label the same 10% independently, to measure agreement.

## What the labeller produces
For each document, the correct records in the same shape as `fixtures/synthetic/*.expected.json`: field, value, and where it appears (line, cell, or page). A field the document does not state is left out, never guessed.

## Set requirements
- 200 or more documents.
- Each hard case present in real numbers, not one-offs: amendments, mid-validity changes, PDF attachments, screenshots, multi-supplier emails, mixed-language messages.
- A held-out part (suggested 30%) that is never used to tune prompts or the glossary.
- Each document recorded with who labelled it and when.

## What gets built (Session 10, or earlier if wanted)
- A scoring script: precision and recall per critical field (price, currency, unit, item, validity dates), error types, and how often the system flagged its own uncertainty.
- `config/thresholds.json` with every value `TBD`. A person sets them. Nothing here is guessed.

## Open
- Who labels, and by when.
- Whether anonymised documents are acceptable before the gates clear.
- Launch thresholds (spec 11.3 **[OPEN: set with design partners]**).
