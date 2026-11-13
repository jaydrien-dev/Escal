# Before launch

Things that are fine for the build and must be fixed or decided before real customers use it. Add to this list; remove an item only when it is done and tested.

| # | Item | Why | Added |
|---|---|---|---|
| 1 | **A question to a person must survive a server restart.** Today a form (sign-in, code, dates) waits in the server's memory for 10 minutes; a restart drops it and the job says nobody answered. Store the request, keep the job's place, and ask again after a restart (never store what the person typed). | Founder, 13 Nov 2026: "fine for now, but not at launch" | 13 Nov 2026 |
| 2 | **Real portals and real data.** Files from a real site enter the document pipeline, which is for synthetic data until the Stage B gates (spec 17.2). Do not turn `machine_portals` on for a real organisation before they are met. | CLAUDE.md non-negotiable | 13 Nov 2026 |
| 3 | **Limit the sandbox to the site's own domain.** The computer can reach the whole internet inside E2B (the browser layer refuses other hosts, but the network itself is open). Test and use E2B's egress allow-list. | Defence in depth for a stored login | 13 Nov 2026 |
| 4 | **Spend per job and per day in money, not only model calls.** The daily ceiling counts model calls; sandbox minutes and vision reads are not priced in it. Show the day's total and cap it. | "Usage is billed as used, so spend is always visible and capped" | 13 Nov 2026 |
| 5 | **Move the machine-agent code out of `evals/portal/`** into its own folder, and put the portal scenario suite in CI with a stable model. | Product code should not live under evals | 13 Nov 2026 |
| 6 | **Translate the new strings** (Bahasa Malaysia, Mandarin) marked TODO-TRANSLATE: portals, forms. | Rule: every user-facing string has ms and zh | 13 Nov 2026 |
| 7 | **`ALLOW_HTTP_PORTALS`** is a development switch for plain http test sites. Make sure it is never set in a deployed environment. | A login must not travel in the clear | 13 Nov 2026 |
| 8 | **Parse stored PDFs outside the main process** (`decisions/jev.ts` reads them with unpdf in-process; a damaged file once froze a whole run). | Robustness | 13 Nov 2026 |
| 9 | **Snooze times are 08:00 UTC.** A person's own time zone and working hours are not modelled; "tomorrow" may be the middle of someone's night. | Small, but wrong for anyone far from UTC | 13 Nov 2026 |
| 10 | **Stop ends a job at its next step**, not in the middle of a page load or a long wait for a person; show that honestly in the strip (it does not say "stopping" yet). | Honest about what Stop does | 13 Nov 2026 |
| 11 | **The "Do it" preview is on for jobs started in the product and off in tests.** Decide whether a person may turn it off for a site they trust, and where. | Approval by default (CLAUDE.md) versus too many taps | 13 Nov 2026 |
| 12 | **File cards open files as downloads only** (never in the page). Add a safe preview for PDFs and pictures later; do not serve them inline. | Defence in depth | 13 Nov 2026 |
| 13 | **Take-over is built on pictures, one every 0.9 s, and a person's clicks.** Measure what it costs in sandbox time and bandwidth, cap how long a view can stay open (today: until the question expires, 10 minutes), and decide whether it needs an admin switch. | A live view onto a logged-in site is the most sensitive thing we show | 13 Nov 2026 |
| 14 | **While a person drives, their form posts on that one site go through** (a person acting is the approval). They are listed on the run (`personPosts`), but the platform cannot tell a harmless post from a payment. Decide whether some words (pay, transfer, delete) should still need a second confirmation. | Founder rule: nothing sent without a person; here the person is the one acting | 13 Nov 2026 |
| 15 | **What a person types in the live view is never recorded** (only a count of clicks and keystrokes). If a security review wants a trail, we must choose between privacy and a record. | Passwords may be typed | 13 Nov 2026 |
| 16 | **Inline alert actions send a fixed instruction** to the client's chat; a helper then drafts. Review the wording with a real user, and decide whether the chips should be editable. | Wording | 13 Nov 2026 |
