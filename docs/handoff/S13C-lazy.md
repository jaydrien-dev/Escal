# Handoff: 13C made lazy, and the first day (6 Nov 2026)

## Built
- Shadow mode needs no switch; folders are chosen; the comparison runs after every pull; the main workflow is drafted by itself (`autoDraftMain`); `scanShadow`, `buildDigest` and `draftFromEvidence` were not connected to the product before, now they are.
- One daily ask cap (3). Differences group into one card; hand-done work is silent until a pattern, then one offer; step checks are one page.
- One tap approves all routine memory proposals.
- First day: one-click Google/Microsoft email connect, no up-front settings, staff join by one link (/join).

## Tested
263 tests pass (`tests/shadow.test.ts` 12, new web tests for join, connect, bulk approve). Typecheck and lint clean.

## Not tested
Any real mailbox, the live model drafting from a real digest, and the pages in a browser. Emailing the invite link (needs the 13F sender). The auto-draft retry timing over real days.

## For the founder
- How far back a new mailbox's first pull reads (open): today 0, so the first draft waits for ~10 new messages. A 30-day or 200-message first pull gives value in minutes.
- Placeholders to tune: 2 differences, 5 hand-done, 10 messages (`config/asks.ts`).
- Admins answer all questions. The person who did the work cannot, because the design deliberately carries no per-person data.
