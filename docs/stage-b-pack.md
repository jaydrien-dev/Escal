# Stage B sign-off pack (for the people who must sign)

These gates in `PILOT_CHECKLIST.md` need a lawyer, a contract or a tester, not code. This page says what each person needs to be shown. It is written from what the code does on 23 Nov 2026; check it before you rely on it.

## Where a business's data goes (for the privacy review and the data terms)
| Service | What it receives | Used for |
|---|---|---|
| OpenRouter and the model host | Text of client mail, chat, memory facts and documents the helpers read; the helpers' prompts | Every helper, the operator, extraction, drafting |
| TypeSafe (Jev) | The text of a message or document, with a typed question | Routing, classification, confidence, memory risk |
| E2B | The pages a helper browses, files it downloads or is handed, what it types (a stored login is typed by the platform, never shown to the model) | The helpers' browser and computer |
| Google or Microsoft | Mail and calendar read with the owner's consent; mail sent from the connected mailbox | Inbound mail, calendar, sending |
| Stripe | Payments read with a read-only key | Seeing money arrive |
| Meta (Facebook) | Posts a person approved | Marketing (not yet connected) |
| A speech-to-text service | Voice recordings, when a key is set (none is set now) | Voice input |

## Gates and what each person needs
- **Malaysian privacy law review (PDPA):** the table above; `docs/before-launch.md`; where data is stored (`./data` and `./storage` or the host's Postgres); the export and restore functions; that nothing is deleted, only archived.
- **Data terms with each provider:** the table above, one agreement each.
- **Design-partner agreements:** what the product does and does not do (nothing is sent without "Do it" except routine kinds the owner allowed; it never files tax, pays or signs); that it is an early version.
- **Accuracy:** `npm run evals:jev` (last run 23 Nov 2026: every suite 100% when sure; two suites 94% and 90% overall, with the misses unsure).
- **Rollback drill:** `docs/runbook/rollback-drill.md` (run locally on synthetic data; it must be run in staging by a person).
- **Penetration test:** the public surface is the web app and `/webhooks/stripe/<tenant>`; the helpers' computer has the open internet (before-launch 3, 17, 18).

Safety switches that are OFF for testing and must be decided before real customers: the privacy layer, admin-only screens, the approval card before a site job, `machine_portals` and `machine_computer` defaulting on (before-launch 21, 23, 24).
