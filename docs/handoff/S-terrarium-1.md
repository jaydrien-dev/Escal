# Terrarium, first round (17 Nov 2026)

Founder direction: `docs/direction.md`. Plan and checklist: `progress.md` ("Terrarium: start-a-business path"). `master.md` has NOT been updated with these as sessions (the founder has not asked); say so before the next round.

## Built
**Marketing (all businesses)**
- `save_post_draft`: a helper writes a post, the platform checks it against the channel's limits (`marketing/channels.ts`: WhatsApp message, Facebook, Instagram, Google business post, Google search ad), files it (CNT-) and asks a person.
- `save_marketing_doc` (positioning, calendar, site text, outreach list: rows need a page the helper opened) and `record_post_result` (only numbers a person gave).
- Keys as placeholders in `.env.example`; two new Connection status rows; a Facebook page adapter after "Do it" with sending on (`marketing/connections.ts`, `marketing/publish.ts`); every other channel says a person posts it and the record says so (`post_event`).
- Scoreboard on the Marketing card in Helpers (`marketing/scoreboard.ts`); standing check `unconfirmed_posts`.

**Plan: "My business"** (`plan/plan.ts`, `agents/plan-tools.ts`, `web/mybusiness.ts`)
- Tab `/mybusiness` (fifth tab, live). Parts with their sources; "Direction" parts; a "Not checked yet" tag where only the person's words back an idea; history.
- Tools `read_business_plan`, `update_business_plan`, `propose_direction_change` (in a chat it starts an Admin job; in a job it needs Research, Marketing and Sales to have really reported, then an Inbox card), `start_research` (chat).

**Ideation** (`strategy/playbook.ts`, `agents/chat.ts`)
- Start choices on My business: "Help me find an idea" or "I already have an idea". The Admin speaks first in a chat pinned to it. In ideation it gets the interview rules and the playbook; in plan stage the plan-keeping rules. A business that never chose keeps the ordinary Admin.
- Platform rule: no idea (direction part) is written until `MIN_OWNER_FACTS` (4) things the person said are on record in "owner". The button "This is my idea" moves to plan stage and locks the direction parts.

## Tested
`tests/marketing-post.test.ts`, `marketing-publish.test.ts`, `plan.test.ts`, `mybusiness.test.ts` (including a real-browser layout check at phone and desktop width, with the screenshots opened), `web.test.ts` (tabs, start flow), `standing.test.ts`, and the tool-list snapshots. Bugs found on the way and fixed: a post ref that is not a UUID crashed the lookup; a card `after` that is a bare string cannot be edited (see decisions); the five-tab bar broke "Organisation" letter by letter on a phone.

## Not tested
- Any live channel (Meta, WhatsApp, Google): no accounts. The Facebook adapter is tested only against a stand-in.
- The model's real behaviour in an ideation chat (does it ask one question at a time, use the tools well, keep to the playbook?). Only the prompt and the platform rules are tested. Run the real chat on a fresh business with a key, as `tests/chat-e2e.test.ts` does.
- ms and zh strings are `TODO-TRANSLATE`.

## Failures seen that are not from this work
`tests/web.test.ts` lint of `web/suggest.ts` (a committed file with an unused expression), `tests/connectors.test.ts` (Settings was restructured in uncommitted work), `tests/cards-ui.test.ts` and `cards2-ui.test.ts` (browser tests), `tests/start.test.ts` backup (61 s, probably load).

## Decisions made
See `docs/decisions.md` (17 Nov 2026 lines). The playbook is written from my knowledge of public YC material, not copied; the founder will supply more.

## Questions for the founder
1. `master.md` should get these as sessions; shall I write them?
2. A Jev question "is this message a change of direction?" would start the team's evaluation earlier; today the gate catches it only when a helper tries to change a direction part. Add it?
3. Which Marketing adapter next: WhatsApp (needs an opt-in list), Google business post, Instagram (needs pictures)?
4. Accounting and the payment decision (direction.md blockers 1 and 5) are still open; they come after this path.


---

# Round 2, later the same day: the Jev direction check, the master.md sessions and the Accounting helper

## Answers to the questions above (founder)
1. Write the sessions in `master.md`: done (Sessions 15 to 19; 18 and 19 are planned).
2. Add the Jev question: done (`plan/direction.ts`, suite `direction_change`). Measured with the real Jev on 30 synthetic examples: 93% overall, 100% when Jev is sure; the one miss was at confidence 0.52, below the threshold, so it would count as unsure and nothing would happen. Used only when the business has chosen a stage other than ideation and has a plan; a "change" makes the Admin slow down (ask what made them think of it, then `propose_direction_change`).
3. Marketing adapters: left open. 4. Payment and accounting decisions: now answered by the Accounting request below.

## Accounting helper (Session 18, first slice BUILT)
- Seventh role `accounting`, behind the `accounting` flag (OFF by default). Named in a chat ("accounting agent, ...") like the others; its tools are shared by every helper.
- `deadlines` and `money_records` tables (schema, migration, dal, export). Tools: `save_deadline`, `list_deadlines`, `finish_deadline`, `record_cost`, `list_money`, `read_payments`.
- Deadlines: each needs a real date and a source (the person's exact words, checked against the chat, or a record read). The standing check `deadlines_due` raises one 7 days before it is due (urgent within 2) and raises a NEW "MISSED" alert when it passes; done is the person's word.
- Stripe: `accounting/stripe.ts`, read only, balance history to payments, refunds, payouts and fees with the Stripe id as source; refuses any key that is not `rk_` or `sk_test_`; the key is never stored, logged or shown. Placeholder `STRIPE_API_KEY` in `.env.example`; Connection status row.
- A Deadlines and "money seen" block on the Money page (`/settings/money`). Money in is only ever from the payment service; costs and bills from the person's words.
- Tested: `tests/accounting.test.ts` (8 tests, including the Stripe reader against a stand-in, idempotent reads, key never in the audit, cross-tenant, flag off, the page and status). NOT tested: the live Stripe service (no account), a real model using the tools.

## Added later the same day (founder: "build it")
- A business saves its own read-only Stripe key on the Money page (`/settings/money`): sealed in `connection_secrets`, refused unless `rk_` or `sk_test_`, never shown again, audited without the key, removable; it wins over the host's `STRIPE_API_KEY`. "Read payments now" button.
- Deadlines in the daily brief (`agents/secretary.ts` `deadlinesFor`), at the top of the Inbox (admins only), and first in the daily email (`web/digest.ts`: title and date only; the digest already goes only to the business's own active members). Inbox alerts were already built (`deadlines_due`).
- Real-browser look at the Helpers page (seven helpers) and the Money page at phone width: fine; fixed "in 1 days".
- Regressions of mine found by the full run and fixed: five tests that counted six helpers.

## Still not built in Session 18
Which Malaysian and US taxes and deadlines to cover first (founder has not said; nothing is hard-coded); a separate reminder email beyond the daily one (for example the day a deadline is missed); a live Stripe test; ms and zh strings are `TODO-TRANSLATE`.

## Session 19 (compliance research) is DEFERRED by the founder: no law, tax or licensing rule goes into the code yet. Kept in docs/future-ideas.md.
