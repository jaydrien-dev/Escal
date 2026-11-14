# Chat approvals and a loose-ends sweep (13 Nov 2026)

## Built
- `chat/approve.ts`: a person can answer a waiting card by saying so in the chat. Jev reads the message as approve, decline, change or other (`APPROVAL_QUESTION`). Approve runs `doIt` (or `doAll` in a several-clients chat), decline runs `notThis` with the person's words as the reason, change makes a new preview and closes the old card only once the new one exists (a quote through the usual price rules, a message rewritten by the writer with a figure check). Wired in at the top of `send()` in `chat/chat.ts`.
- Guards: only a card among the last 8 messages counts; two waiting cards are never guessed between; Jev unsure or down means an ordinary message; a person who may not decide is told so and the log says "refused"; every decision is still audited by the approval itself.
- Helpers are told how approving and sending work here (`agents/brief.ts`, `platformBrief`): the person presses "Do it" or says yes, never "someone with send rights"; whether sending is on is read live through `registerPlatformFacts`, set in `chat/session.ts`, because no file in `agents/` may mention the send switch.
- Eval suite `approval_reply` (30 examples, provisional labels) added to `fixtures/synthetic/jev-decisions.json` and `evals/routing.ts`.
- Stale test fixed: `tests/secretary.test.ts` now lists the four new read-only `ask_*` / `compare_options` tools.

## Tested
- `tests/chatapprove.test.ts` (9): approve, decline with reason, change a quote, a change that cannot be made leaves the original, change a message, an ordinary message, two cards, an old card, Jev down, a person who may not decide, "yes" and "no" in a several-clients chat.
- Full `npm run check` before this work: 2 of 595 failing (the guard test, which my first brief change had broken, and the stale tool list). Both fixed.

## Not tested
- The new Jev question was run against the real Jev on 13 Nov 2026 (`npm run evals:jev`): 30/30 on the synthetic, provisionally labelled set, 26 sure at the 0.7 threshold and all right, 13% unsure. The set is small and written by us, so this is a first measure, not proof on real messages.
- A change to a quote with the real quote reader: the combined text (earlier requests plus the change) is read by a model that was told to use only numbers written in the request, so two percentages in one text may confuse it.
- The page in a browser.

## Why the product could not send
Three switches, all off or empty by design: the `third_party_send` switch (Settings, off by default), a mail server (`SMTP_HOST` and `SMTP_FROM` in `.env` are empty), and an address on the client. Until all three are set, "Do it" approves, moves the client and hands over the text to send by hand.

## Questions for the founder
- Decided (founder, 13 Nov 2026): a "yes" may approve a quote below the margin threshold, never blocked, always with a warning. `doIt` adds "Warning: this quote is BELOW your margin threshold (x% over cost against y%), and it was approved anyway." for the button, the chat and "Do it for all" alike.
- Approvals that are not in a client chat (price book, memory proposals, workflow changes) are still decided in the Inbox only.
