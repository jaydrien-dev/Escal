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
