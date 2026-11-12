# Product habits round (13 Nov 2026): rhythm, trust, easy input, first look

Goal (founder): an instinctive, lazy app where the business runs on its own except for approval, with a simple UI. One idea per screen, one button.

## Built
**Rhythm**
- The Inbox ends: "You're done for today", with a team-level count of what was handled in the last day and a link to "What changed" (admins). With items, one line says "Nothing urgent." or "N need attention first." and the overview tiles count each lane.
- "I'm away" (Settings, a fold): pick a person and a day; it is an ordinary delegation, now also covering the away person's clients' quotes. Ends by itself or with "I'm back".
- Email: a one-tap link for plain changes (no money, nothing sent, Jev sure) for employees; admins open the app. Friday's email carries the week in a line (counts only).
- Phone install already existed (manifest and icon).
**Trust**
- Business shows each live routine's progress toward the existing exception-only rule. At the rule's numbers an Admin check offers it and "Make this automatic" is the existing mode-change approval item. "Ask me again" goes back the same way.
- A stage move can be undone for ten minutes (from the audit trail).
- "What changed" (admin): the last two days in plain words from the audit trail.
**Easy input**
- Settings > "Bring in a list": paste cells (clients or supplier prices). No model; headings matched; one card; every row keeps its line; unusable rows are skipped with the reason; the same list twice is refused; the real-data screen applies.
- "Same as last time" (new Jev label `repeat`; client-chat suite 18/18) repeats the latest quote through the normal price rules.
- A Sales check suggests quoting clients who have no quote while prices are on record; the link only types the request into the chat.
**First look and learning**
- First days of mail: "Here is what I found in your mail" (emails read, clients opened, price lists waiting).
- Employees' Inbox heading is "My day".
- J and K move between Inbox cards; navigation only, ignored while typing.

## Tested
503 tests (new: tests/rhythm.test.ts 7, tests/trust.test.ts 4, tests/input.test.ts 8). Live Jev: routing 98%, client chat 18/18.

## Not tested
Any of it in a real browser; the email links with a real mail server; the Friday email on a real Friday with a real week of data.

## Not built, and why
See docs/future-ideas.md, "Waiting on something outside the code".

## Questions for the founder
- Is 10 minutes the right undo window for a stage move? (`undoTarget` in web/tabs.ts, a placeholder.)
- "Handled in the last day" counts decisions, closed alerts, stage moves and messages sent; add or remove kinds?
- The exception-only numbers (100 decisions at 99%) are the existing rule; the offer uses them as they are.
- ms and zh strings are marked TODO-TRANSLATE.
