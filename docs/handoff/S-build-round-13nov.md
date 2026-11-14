# Build round, 13 Nov 2026: filing system, one-off lines, taps, speed, profit, rates, reorders

For every kind of business, for non-technical people (CLAUDE.md "Who it is for").

## Built
- **Filing system** (`agents/filing.ts`, `web/filing.ts`, table `filing_codes`): one unique code and one place for quotes, messages, supplier orders, documents, memory, prices, jobs and marketing. Given at creation (quotes and client messages show it in the preview) and by a sweep every ten minutes. The Filing page (Settings) is a collapsible tree with search and two downloads (spreadsheet index, full file). Add-and-read only at the database.
- **One-off lines** (`agents/sales.ts`, `chat/session.ts`, `agents/llm.ts`): something with no price on record is quoted from a typed price and optional cost; works with no price list at all; marked in the preview only; margin unknown without a cost; asks for a missing price or currency; below-threshold warning as for any quote.
- **Dead ends are taps:** two prices give one tap per supplier; no markup gives taps from real values (the minimum, the last quote's markup); an unpriced thing offers "Ask the suppliers for a price on ...". When that supplier's price is approved into the book, the client chat is told once, with taps to quote it (`onPricesAdded`).
- **Speed:** routing starts at once beside the action question; quote-many and new-client run side by side (`chat/chat.ts`).
- **Profit this month** on the owner view (`web/owner.ts`): approved quotes, and where orders were placed with suppliers what was charged against what the orders cost; unknown costs and mixed currencies said, never filled in.
- **Exchange rates** (`agents/fx.ts`, Settings): admin-set, dated; a quote in one currency converts at that rate or stops naming the missing pair.
- **Reorder check** (`agents/standing.ts`): "usually reorders every N days, the last was M days ago", link opens the chat with "same as last time".
- **Horizontal scrub:** sector words removed from tests, docs and the CLAUDE.md example; "Who it is for" added to CLAUDE.md.

## Tested
New: `tests/filing.test.ts` (6), `tests/adhoc.test.ts` (7), `tests/profit.test.ts` (4), `tests/fx.test.ts` (3), `tests/speed.test.ts` (2), a reorder test in `tests/standing.test.ts`. Existing tests updated where they asserted the old "no prices, cannot quote" stop, the old wording, a call-order counter and the list of standing checks.

- **Quote as a document** (`web/quote.ts`, `chat/company.ts`): `/quote/<id>` is a print-ready page (the browser's Print box also saves a PDF) with the filing code, the business's own name and details and an optional terms text, all typed once by an admin in Settings and printed exactly as written; client-facing numbers only, a draft says so. The approval confirmation links to it. Terms are the place future additions go.

## Not built or not proven
- **Contacts built from mail** is the only audit item not built (see below).
- **Contacts built from mail** (item 7, second half): clients already open from mail; suppliers' emails are not learned (a wrong address would send a price request to the wrong person). Needs a decision on how a supplier sender is recognised.
- **Speed is not measured:** no real Jev or model was timed. The tests prove the questions run together, not how many seconds that saves.
- **The new reading of a one-off line by the real model** (`llmQuoter`) has not been run against it; the tests use a stub reader.
- **Jev accuracy:** the new quote reading is not a Jev decision, but the taps sent as messages (for example "Ask the suppliers for a price on ...") rely on the existing action question labelling them correctly. Run `npm run evals:jev` with the key.
- Filing a changed client name: a code's folder is fixed when it is filed, so a renamed client keeps its old folder name.
