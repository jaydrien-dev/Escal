# Handoff: lazy outcomes round (14 Nov 2026)

Founder asked for: chase anything (1), renewals (2, Admin), reorders (3, Sales), month pack (4, Admin), do it again (5), regulars first (7), what to charge (8), back from away (10).

## What was built
Every new producer only PREPARES a preview (fixed wording, no model) in a client's chat; "Do it" is still the approval, and all of them show up in Today's plan (`web/plan.ts`) with the rest. Nothing new sends by itself and every sweep stops at the big red button.

- **Chase** (`chat/chase.ts`): a supplier order with no answer after 3 business days gets a reminder to the supplier (kind `supplier_chase`, in the client's chat, at most 2, skipped if the supplier has written since); a regular client (3+ orders) silent for 15 business days gets a friendly check-in (kind `checkin`, one per 60 days). Together with the quote follow-up and the payment reminders that already existed, that is "chase anything". Button "Look for things to chase" at the bottom of the Inbox (`POST /inbox/chase`).
- **Do it again** (`chat/repeat.ts`, table `repeat_rules`): "Every week / 2 weeks / month" chips on the client page. When due, "same as last time" is prepared as a preview. With no rule, a regular client's own ordering pattern decides (the same maths as the existing "usually reorders" alert, which is closed when the preview is made). A rule stops by itself if the client is Lost.
- **Renewals** (`chat/renewals.ts`): a current fact with an end date within 30 days (or ended within the last month), named like a client, gets a renewal note as a preview in that client's chat; named like a supplier, an Inbox alert carries the note as text (suppliers have no chat).
- **Month pack** (`agents/filing.ts`, `web/filing.ts`): `/filing/month?m=YYYY-MM` and `/filing/month.csv`, by kind with every code; an alert in the first 10 days of the month says last month's pack is ready.
- **What to charge** (`chat/session.ts`, `pastPrices`): a one-off with no price offers up to three real earlier prices (client and day shown) as one-tap choices. Never a cost or margin, never a guess.
- **Back from away** (`web/inboxextras.ts`): when the "I'm away" hand-over has ended, the person is welcomed back once: what the delegate decided (by name, one line each), mail and new clients since, what still waits. "Got it" hides it.

## Tests (all pass alone)
`tests/chase.test.ts` (5), `repeat.test.ts` (4), `renewals.test.ts` (3), `monthpack.test.ts` (2), `away.test.ts` (2), one new case in `adhoc.test.ts`. Full `npm run check`: see progress.md.

## Not tested / not built
- Nothing was run against a real mail server or real data. The wording of the new messages is placeholder English; ms and zh strings are `TODO-TRANSLATE`.
- No stock figures exist, so "running low" is only read from a client's own ordering pattern. Email is the only channel (WhatsApp held).
- Suppliers have no chat of their own: supplier reminders live in the chat of the client the order is for; supplier renewals are alerts, not previews.
- Reply detection for suppliers is a match of their address in the sender of mail the connected mailbox has read.
- The month pack counts by the day the filing code was given, not the day the thing was made.
- Unused before and after: `trackDeadlines` (agents/admin.ts) is still not called anywhere; renewals do not use it.
- All thresholds are placeholders in `config/asks.ts` (SUPPLIER_CHASE_BUSINESS_DAYS, REGULAR_QUIET_BUSINESS_DAYS, CHECKIN_REPEAT_DAYS, RENEW_WITHIN_DAYS...).

## Questions for the founder
1. Numbers (3 business days, 15, 30): kept as starting values; the founder said they can be changed later in `config/asks.ts`.
2. DONE: "every month" is now the same day of each month (a short month uses its last day).
3. DONE: the "price about to end" alert now carries a ready note to the supplier (shown, never sent for them).
