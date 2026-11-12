# Vision test set

Sixteen invented documents (no real supplier, price, person or document) with the exact answer for each in `<file>.expected.json`:
clean, tilted and speckled, small, low-contrast photo, mixed Chinese/Malay/English, decoy old prices, a note with no prices (nothing should be extracted),
a dense table, handwriting-style type, very small and soft, sideways, two currencies, shaded page, a text PDF over two pages, and a scanned (image-only) PDF.

- `make.ps1` draws the images and writes their answers from the same data (Windows PowerShell 5.1). It is saved with a byte-order mark so the Chinese text survives.
- `pdfs.ts` builds the two PDFs. Run after `make.ps1`: `node fixtures/labelled/vision/pdfs.ts`.
- Score a model: `npm run evals:vision` (the model in `LLM_MODEL`), or `node --env-file=.env --experimental-transform-types evals/vision.ts <out.json> [--direct] <model> ...`.
  By default a picture is copied into text first and read from the copy (how the platform works); `--direct` sends it straight to the model.
- A model must pass this before it is trusted with pictures (CLAUDE.md). It only measures: which model to use is the founder's decision (D26).
