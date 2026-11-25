# Audit: what stops a self-running business with minimum approval (24 Nov 2026)

Sources: the code and `.env` (presence of keys only), `docs/direction.md`, and the owner's dev database as of the 23 Nov 16:11 backup (a small, old sample: 67 helper jobs, 11 approvals in all, so rates below are indicative, not measured). Nothing here was tried against a real customer.

## What "minimum approval" should mean
The owner approves only what the law or a signature needs, what commits NEW money or identity beyond a standing mandate, and anything irreversible. Everything else goes by itself, is reversible or visible after the fact, and a silent owner never stalls the business.

## A. Plumbing: nothing can run unattended yet (config, not design)
1. **Hosting and database.** The business runs only while `npm start` runs on the owner's computer, on a built-in database (PGlite) that opens in one process. It was corrupted on 23 Nov (the damaged copy and the backup both aborted on open; one backup was restored). `POSTGRES_URL` is unset. A business that must run on its own needs an always-on host (railway.toml exists) and real Postgres.
2. **Inbound mail** is read every 60 seconds by default once a mailbox is connected (correction, 24 Nov: this item first said it was off; `MAIL_POLL_SECONDS` only changes the interval). Check that a mailbox is connected and its sign-in has not expired.
3. **Outbound and alerts are off.** `SMTP_HOST`, `SMTP_FROM`, `PUBLIC_BASE_URL` are unset: approved messages are "not sent", and the daily email, the overdue-card email and any urgent alert cannot reach the owner. The owner is only told if they open the app. An approval with no way to reach the owner is a stalled business.
4. **No demand channel.** Facebook page id and token are unset; Marketing posts are only drafted. No other channel exists (WhatsApp, Instagram, TikTok, ads are not built).
5. **No push.** Urgent approvals by email or WhatsApp are still an idea; today the owner must look.

## B. Approval rules that force a person in (design)
1. **Money kinds wait by default.** Quote, payment request and supplier order need an allowance (kinds, a per-item limit, a currency, a known margin at or above the minimum). Nothing is set by default, so the first run waits for every one. Fix: ask once, at setup, for a standing mandate.
2. **Posts cannot be granted.** `post_draft` is `rule: person` and not in `GRANTABLE`. In the sample, 3 posts were escalated and never decided, 1 rejected. Marketing is the demand engine, so this one rule can stop growth. Fix: grant posts with a daily cap and a no-spend rule.
3. **Written replies can never be granted.** This is most of a service business's day. Fix (a founder decision, it overrides a stated rule): a typed Jev decision "is this a routine reply whose every fact is sourced", with a labelled suite, then allow it under a daily cap and an undo window.
4. **The site browser asks every time.** Any button named submit, pay, order, send and so on waits for "Do it", with no way to remember (`remember: null`). The helper's own computer asks mid-run too. Registrations, orders and uploads need many presses. Fix: allowances by site and action class ("orders up to X on supplier S").
5. **Silence means stop.** Overdue approvals escalate, then after a week become "not done"; nothing is ever approved by silence. Safe, but for low-risk reversible kinds a policy "go ahead after 24 hours unless stopped" would remove the bottleneck. This is an owner decision per kind.
6. **Trust has to be earned per kind.** Autopilot needs 5 decided items at 95% clean per kind (no sharing between businesses). A new business starts cold. Fix: a seed can carry the earned rates as a starting point (Session 20), still audited.
7. **Question budget.** At most 3 questions a day reach the Inbox (founder rule). Good for the owner, but with many businesses the questions must be ranked by value, not first come.

## C. Capability gaps: things the business cannot do by itself
- Pay anyone (Stripe is read only by design), file anything, sign anything. Errands and "things only you can do" are by design a person's.
- Deliver or fulfil: no executor.
- Customer channels: email only.
- Software and hardware products: the desktop connector (this session) is a first slice; design files, sourcing and deployment are not built.
- Irreducible approvals to keep, whatever else is automated: identity and legal acts, signatures, tax and filings, a change of direction, spending beyond the mandate.

## D. Reliability: the team does not finish enough
In the sample, of 67 helper jobs 46 finished, 8 failed and 13 stopped (31% did not finish; the Builder, since removed, accounts for 9 of them). 41 errors were reported. Jev logged low confidence on 33 of 118 decisions (28%), and each of those goes to a person; if Jev is down, every typed decision goes to a person. Retries are one per job. A self-running business needs the failure rate and the unsure rate measured per kind and driven down, with the reason for each failure shown, not only counted.

## E. No goal and no scoreboard
The operator runs hourly but its `mandate` is optional and there are no targets. Money is visible only through the read-only Stripe key (not configured per business here), so there are no honest numbers to steer by (direction.md items 1 and 4).

## F. Safety rails to add BEFORE raising autonomy
Spend caps in money exist but are opt-in; there is a pause and a stop-all and an audit log. Missing: an anomaly stop (autopilot halts itself when a kind is rejected or edited more than usual, or when volume jumps), a per-kind undo window, and one daily "what I did" summary that is the owner's main check instead of per-item cards.

## Order of work (smallest owner effort first)
1. Plumbing A1 to A4 (host, Postgres, mail in and out, one channel). Without these nothing else matters.
2. A one-screen "how much may the team do by itself" setup that sets the allowance, posts, replies and a daily money limit together (B1, B2, B6).
3. Anomaly stop, undo window and the daily summary (F), so more autonomy is safe.
4. Reliability work (D): reasons for failures, Jev labelled data from real approvals.
5. Site allowances (B4) and routine replies (B3, founder decision).
6. Goal and scoreboard (E) once money is visible.
7. Silence policy (B5) per kind, if the owner wants it.

## Status after the first round (24 Nov 2026)
Done: B2 posts and B3 replies grantable with caps, hold and checks; B5 silence rule (routine kinds, 24 h); B6 partly (no seed priors yet); F anomaly stop, 30 minute undo window and the daily "what the team did" lines in the email; B4 per-site allowances; D two cheap fixes (one retry with more room when the model runs out, a clearer report error); shutdown no longer leaves the database open. Not done: A1 always-on host and Postgres (the owner's step), A3 SMTP and public address (needs the owner's mail account), A4 Facebook keys (the owner's account), E goal and scoreboard, B1 a single "how much may the team do alone" setup screen (the existing allowance form now holds it), the money-based limits.
