# Handoff: three tabs, client sessions with say it / preview it / do it (8 Nov 2026)

## What is built now
- **Three tabs.** Inbox, Chat, Settings. Memory and privacy and the old Business page (titled "Helpers and rules") are two buttons at the top of Settings; Settings stays highlighted on them.
- **Client sessions** (see S-clients.md): a chat per client, a stage, who may see it.
- **Say it, preview it, do it** (`chat/session.ts`). In a client chat the employee writes, for example, "ok quote him 500 item-one at 12% over cost".
  1. Jev decides whether it is a quote request (`QUOTE_QUESTION`); if unsure or down, the message is routed as usual and nothing is guessed.
  2. The model only reads it into typed fields (`llmQuoter` in `agents/llm.ts`). Each line must match a price on record that is valid today. No price, two prices for an item, or no price/markup stops with a plain reason and no card.
  3. `draftQuote` makes the quote and its approval card; the chat shows a preview (lines, total, margin against the threshold, warnings) with "Do it" and "Not this".
  4. "Do it" approves the card, marks the quote approved, moves the client to Quoted if it was earlier, and says plainly that nothing was sent (sending is off).
- **Who decides.** The employee who handles the client may decide that client's quote (`handlesClientQuote` in `approvals/approvals.ts`, which looks the quote up and checks access to its client). Admins may always, and see every session and every card in the Inbox. Someone without access to the client is told it does not exist.
- **Small jobs** (`session_jobs`) and **session notes** (`memory_items.thread_id`; read only in their own session, never in business memory or another session; the helper in that session sees them). No memory of a helper's own.
- Removed the same day: per-client plans, turn-on, practice mode, the `phase` step field and the loosened database guard (activation is admin-only again, restored by the migration).

## Added after (everything on the earlier not-built list that could be built without a decision)
- **Other previews.** An order confirmation and a payment reminder, written from the client's latest approved quote with fixed wording (no model), each with Do it / Not this. A confirmation moves the client to Confirmed; a reminder moves nothing. With no approved quote, the chat says so. "Add a job to ..." adds a small job directly (no preview: it only adds a line anyone can tick off). Jev decides which of quote / confirm / remind / job / other it is (`ACTION_QUESTION`); unsure falls through to normal routing.
- **Two prices.** Naming the supplier ("from Supplier Delta") picks one; otherwise it asks and lists the suppliers. No buttons, no guess.
- **Share a note with the business.** A button on each session note sends it to Memory as an ordinary proposal (Jev's tier, privacy check, Inbox approval). The note stays in the session.
- **Take access away.** Admin form in the client bar; the access row is marked ended, audited, nothing deleted.
- **Stage list editor.** Settings, admin: one stage per line; the last is the end of the journey.
- **Owner view (13I).** Top of an admin's Inbox, folded. Quoted margin vs threshold (realised margin says it needs invoices and shows no figure), what needs a person (escalated approvals, overdue tasks), clients in progress by stage with how many are older than 30 days, and speed (median days from first contact to the last stage) only once 10 clients have finished. Both numbers are placeholders in `config/asks.ts`. Team level only.
- **Strategy chat** now reads the session's notes too.

## Added after the founder's answers (same day)
- **Mail opens client sessions** (`chat/intake.ts`, wired in `integrations/mailbox.ts`). For a new message in a folder people receive in: a sender already stored on a client joins that client's session with no decision; otherwise Jev decides (`CLIENT_MAIL`) whether the sender is a client or a prospective one. Client: a client and a chat are opened (name from the From header, or the address; the address is stored on the client, one client per address), shown to the whole team, with a message saying who wrote, the subject and where the original is stored. Not a client, unsure, Jev down, no Jev, our own address, or older mail pulled by a search: nothing opened. A failure is audited and never stops mail being read. The email body is not copied into the chat yet; the message points to the stored original.
- **Payments by hand, no Stripe** (`client_payments`). In a client session: amount, currency, note, then "Payment received" or "Not received yet". Received moves the client to Paid and says plainly that it is the team's word. Setting in Settings (admin): a marked payment waits for an admin to confirm before the client moves to Paid; the admin confirms or does not in the client's Payments fold; the owner view counts the ones waiting.
- **Helpers start jobs from chat.** Sales, Marketing and Admin: when Jev reads a message as "go and do this" (`JOB_QUESTION`) and helpers are connected, a job starts (its own loop, tools and limits from S-team) and the chat says so at once; the result is posted back to that chat with the sources it really read, or why it stopped (`taskText`). In a client chat the job carries the client name and that session's notes. Jobs left waiting after a restart also post back. Without helpers connected, or on a plain question, the message is answered as before.

## Layout fix
The client's own things (stage, small jobs, notes, payments, sharing and access) are no longer inside the chat window. The chat shows the client's name, the stage and a "Client details" button; those things live on a page of their own at `/chat/t/ID/client`, with a link back to the chat. Edits made there return to that page.

## Tested
`tests/clients.test.ts`, 10 tests: clients and stages, visibility, cross-tenant; jobs; session notes; the full quote flow (preview, nothing done until the button, stage moves, audit trail, second press refused); admin can decide, a stranger cannot, "Not this" changes nothing; no guess on missing price, two prices, no markup or an unsure Jev. Added: confirmation and reminder previews, naming a supplier, a job by saying so, sharing a note, ending access, the owner view, the Strategy chat reading session notes, and a page-level test that renders the client pages, the stage editor and the owner view. Lint, typecheck and all tests pass (see the final run).

## Not tested / not built
- The real model reading a quote request (`llmQuoter` is not run against the live API); layout of the new pages at phone width.
- **Left out on purpose:** stage deadlines (founder: fine), a payment service (dropped), real sending (off by design).
- Strategy and the Builder still answer in the chat; only Research, Sales, Marketing and Admin start jobs.
- A session opened by mail is visible to the whole team; whether it should instead go to whoever connected the mailbox is a choice for you.
- The real model deciding who is a client (`CLIENT_MAIL`) and reading jobs is not tried live.
- Helpers' own research jobs do not read session notes.
- The Helpers and rules page (pause switches, spend, the rules list) is still a page of its own, reached from Settings, not merged into the Settings page.

## For the founder
Stage names and closing, the deadlines, how mail should find its client, and whether to connect Stripe are the decisions that unlock the rest.

## Sending, quoting many clients, moving back (9 Nov 2026)
- **Real sending, still behind "Do it".** Settings (admin): "Email approved quotes and messages to clients" turns `third_party_send` on (OFF by default; audited by `setFlag`). When it is on, a mail server is set (SMTP_*) and the client has an address (typed on the client details page, one client per address), "Do it" on a quote, confirmation or reminder also emails it and says "Sent to ...". A quote email shows lines and total only, never cost or margin. No flag, no address, no server, or a failed send: approved, moved, and said plainly that nothing was sent (a failure is audited as `client.message_send_failed`). The previews say which of the two they are.
- **Replies go to the mail server's From address**, not the business's own mailbox. If that inbox is not read, replies are missed. A Reply-To (the connected mailbox) is the likely next step.
- **Quote many at once** (`prepareBulkQuote`, Jev question `BULK_QUESTION`, only in a chat that is not a client's and is not pinned to an agent): clients at the first stage the person can see (at most 50), each gets its own preview in its own chat; the origin chat lists who is ready and who was skipped, with the reason; "Do it for all" (`doAll`) approves each one with the normal rules, so an employee only approves clients they can see. The list of ids is kept in the audit log (`quote.bulk_prepared`).
- **Moving back:** a person can move a client to any stage, either way (it always could by hand); a new quote now also brings a client back to Quoted from Waiting or Confirmed. Paid, Closed and Lost clients stay where they are.
- **Not tried:** a real mail server; the live model on `BULK_QUESTION`; the page at phone width.
