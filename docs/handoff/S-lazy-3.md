# Handoff: the Inbox as a habit (6 Nov 2026)

## Built
- One-line approval cards: a sentence, then Approve / Reject (the suggested one is the filled button). Before/after, confidence, note and edit are folded under "Details, note and edit".
- A "n waiting for you" line, a count on the Inbox tab, and `(n)` in the browser tab title on every page.
- Empty Inbox is a closing state: "All clear for today" plus what the platform recorded in the last day (emails read, facts added to memory, quotes drafted). Counts come from the audit log only (`TenantDal.countActions`).
- Admins see one "Getting started: x of 5" card at the top of the Inbox with a button to the next step, instead of hunting through Settings.
- Business shows "n of N parts of your business are running".
- Installable on a phone's home screen: `/manifest.webmanifest` and `/icon.svg` (colours from the tokens; the name is the plain "Work inbox", not the product name).

## Tested
New HTTP test in `tests/web12.test.ts` (count, closing state, next step, card order, approve-group over HTTP, manifest, CSP). Lint, typecheck, full suite pass after one test's card count was updated for the new admin card.

## Added later the same day: one card at a time
The Inbox shows one card with "Card i of n", then the next one after you decide it. "Not now" (`/inbox?at=`) moves on without deciding; "Show all" (`?all=1`) lists everything; an error shows everything so the message sits by its card. No script, so the CSP is unchanged. Tested in `tests/web12.test.ts`; two older tests now read `?all=1`.

## Not tested
Any page in a real browser or phone, the install prompt itself, and how it looks (spacing of the count badge, button sizes).

## Not done, and why
- **Undo and real translations** are on hold by the founder (6 Nov 2026) and recorded in `docs/future-ideas.md`.
- (Original note on undo:) An approved workflow step may already have run or sent something, so a button that says "undo" would be a false promise. It needs the engine to say what is still reversible (a hold before dispatch is the safe form). Say if you want that designed.
- **Real ms/zh translations.** The new keys have draft translations, still marked `TODO-TRANSLATE`; the other ~500 strings still show English. Needs a native speaker or a translation pass you approve.

## For the founder
- The count is recomputed on every page view (a `ponytail:` note in `web/server.ts`). Fine for small organisations; cache it later.
- The install name "Work inbox" is a placeholder until the product name clears.
