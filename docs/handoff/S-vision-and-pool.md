# Shared clients, and pictures and PDFs read properly (13 Nov 2026)

## Shared clients (founder: "an easy way to pass work around")
- The chat lists "Clients" (the ones I handle) and "Brought in by others" (with who brought each one). Clients that came in by email are handled by everyone.
- The first action in someone else's client chat (a message, a note, a quote preview, Do it, a stage move) makes you a handler too (`pickUp`, audited `client.picked_up` with who brought it in). Viewing does not. An admin's share is not a pick-up. From then on it is yours in every way, including deciding its quotes. The earlier handler keeps it.
- Tests: tests/pool.test.ts (4).
- Not done: pooling the Inbox's approvals of clients nobody has picked up (they stay with whoever may decide them; picking a client up brings its cards to you).

## Vision
- Pictures and PDFs are copied into numbered text by the vision model once, kept with the document (`source_documents.transcript`), then read from the copy. A value's number must be on the line it cites (before, nothing checked this for pictures). The copy is indexed (helpers can search it and `read_document` returns it) and shown on the Sources page with a note.
- Real email addresses in a copy are refused (Stage A); a copy that cannot be made falls back to the old direct read; running out of credit is said plainly.
- A new labelled test set (16 invented documents, tilted, tiny, low contrast, mixed language, decoys, a no-prices note, text and scanned PDFs) with exact answers: `fixtures/labelled/vision`, `npm run evals:vision`.

| Model | Reads | F1 | Cost for the 16 |
|---|---|---|---|
| anthropic/claude-haiku-5.5 (LLM_MODEL) | directly | 100% | $0.008 |
| anthropic/claude-haiku-5.5 | from the copy (how it works now) | 100% | $0.012 |
| openai/gpt-6-luna | directly | 100% | $0.005 |
| anthropic/claude-sonnet-5.5 | directly | 100% | $0.126 |
| qwen/qwen3.8-flash | directly | 97% (missed the shaded page) | $0.011 |
| google/gemini-2.5-flash-lite | directly | 44% | $0.010 |

- Decision: the single model (Haiku 5.5) stays; no separate vision model (D26). The first run from the copy lost the two-page PDF because the model cited "page 2, line 3" instead of the printed line; the prompt now says to cite the printed number, and it reads all 16.
- The top three are tied at 100%, so this set cannot separate them. It is a floor, not a ceiling: add harder real-world-like documents (more pages, stamps, handwriting) before trusting it on messier input.

## Tested
516 tests plus tests/vision.test.ts (7: copied once and kept, a made-up number rejected, fallback, out of credit, real data refused, searchable, code fences) and tests/pool.test.ts (4). Live: the table above.

## Not tested
Very long documents (a copy is capped at about 8,000 output tokens, so a long PDF falls back to the direct read), real photos, real PDFs with stamps and handwriting, the Sources page in a browser.

## Questions for the founder
- Is "first action makes it yours" the right way to pass work around, or do you want an explicit "Take this on" button as well?
- Do you want a separate vision model after all (for speed or cost)? Today there is no reason to: the current model scores 100% and costs about a tenth of a cent a document.
- ms and zh strings are marked TODO-TRANSLATE.
