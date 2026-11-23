# Next direction: the terrarium (founder, 17 Nov 2026)

Not a session in `master.md` yet and not decided in detail. Kept as the founder's stated direction. Anything below that conflicts with CLAUDE.md (marked CONFLICT) needs the founder's call before work starts.

## Vision
Every business on the platform is like a sim city or a living terrarium: you create it, leave it, handle only what is absolutely necessary, and it grows on its own. People anywhere can start many businesses and earn income, as easy as buying more terrariums. Once a business has run long enough, a model is trained for it from the data gathered, and later a self-training, self-improving system keeps improving a model locally. The user only parks it on a computer or machine.

## What blocks "leave it and it grows"
1. **The platform can't see money.** The team marks payments by hand, no payment provider, accounting deferred. A terrarium that can't tell whether it earns can't steer itself. Needs at least read-only money truth (bank feed, payment webhook or statement). CONFLICT: "no Stripe" (8 Nov) and accounting DEFERRED (spec 3.4).
2. **No way to create one from nothing.** Escal assumes an existing business with mail, clients and a price list. Needs a seed: a purpose, then a plan, then a first offer. This is Stage D idea-to-business intake (flag OFF).
3. **Nothing finds customers.** Helpers handle clients who arrive but create no demand. Marketing has no live ad or social channel, WhatsApp is off, sending is off by default.
4. **No goal or scoreboard.** The operator starts jobs but has no target (revenue up, margin above a floor, cash positive). Needs honest numbers from recorded events (depends on 1) and experiments.
5. **The owner is still the bottleneck.** Autopilot covers routine message kinds only. Needs a standing allowance in money ("spend up to X, commit up to Y"). Today caps count calls and minutes, not money (before-launch 4 and 19). CONFLICT: approval-by-default for money and commitments.
6. **Some steps need a person.** Company registration, bank accounts, tax, signatures differ by country. Needs a "human errand" path with a helper doing the prep.

## What blocks "buy more terrariums"
7. **Unit economics.** Each business burns model calls and E2B minutes; the price must sit above that. Spend in money, per tenant, first.
8. **Self-serve everything.** Signup, billing, templates ("seeds"), a portfolio view, one inbox across all the owner's businesses. Today: one organisation, one Inbox.
9. **Production hardening.** Questions that survive restarts, egress limits, prompt-injection tests, privacy layer (currently OFF), Stage B gates for real data, name/trademark checks.
10. **Scale testing** with hundreds of tenants and queues at once.

## The local, self-improving model
- Stage C, schema-only today; keep that order.
- One small business is unlikely to have enough data for a whole model. Realistic first targets: narrow models for routing, classification and drafts in the owner's voice, learned from approved and rejected decisions.
- A self-training model needs a held-out eval it must beat before replacing the old one, plus rollback.
- "Park it on a machine" needs packaging, an update channel and a sync path (`docs/run-locally.md` is a start).
- Opt-in, derived-snapshot training stays the rule.

## Proposed order
Close the loop for one kind of business: seed, then demand, then work, then money seen, then a scoreboard the operator optimises. Then money-based allowances and a per-tenant cost view. Portfolio, packaging and training sit on top.

## First customers (founder, 22 Nov 2026)
Facebook first; later Instagram, TikTok and Google Ads. The team markets however it judges best, every post and outreach message still waits for "Do it"; the platform never spends ad money. Built: a weekly Marketing job started by the operator for a running business with no client (`agents/operator.ts`), a read-only Facebook check, `docs/facebook-setup.md`. Not built: replies counted as results, Instagram, TikTok, Google Ads.

## Next step
Founder decides the CONFLICT items (1 and 5), then this becomes sessions in `master.md`.

## Decisions (founder, 17 Nov 2026, later the same day)
- Focus on people **starting** new businesses (not only existing ones): the front door. Marketing is needed by every business, so it was built first. Malaysia first, then the US. The product does not promise income. Costs are shown plainly.
- Ideation comes first. A person either works out an idea with the Admin or brings one and jumps to the plan. In ideation the Admin leads and asks, one question at a time, no "surprise me" button, and is deeply educated in the YC playbook, product-market fit and founder-market fit. The Admin always checks that the business keeps going in the right direction.
- Plan: a "My business" tab, always current from the chat. A change of direction is never easy: the whole team evaluates it from every side and recommends, and the person decides.
- Built in the first round: see `docs/handoff/S-terrarium-1.md`. The later steps of the path (launch, first customer, money) are for the founder to discuss.
