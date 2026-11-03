# Open questions and decisions

One list for the founder, collected from every session. Go through it after the build. Each handoff in `docs/handoff/` has the detail. Last updated 4 Nov 2026 (founder walk-through of section A).

## A. Still open, from session handoffs
| # | Session | Question | Today |
|---|---|---|---|
| 1 | S0 | GitHub remote | DONE 4 Nov 2026: origin is github.com/jaydrien-dev/escal; main pushed |
| 2 | S0 | Hosting: Neon, Singapore region. Data-residency check before any real data | DECIDED 4 Nov 2026 (host and region); residency check still pending |
| 3 | S1 | Invitation expiry and session idle timeout | DECIDED 4 Nov 2026: 72 h and 30 min (placeholders confirmed) |
| 4 | S1 | Privacy notice wording (you write it before launch) | `[VERIFY]` placeholder, must not ship |
| 5 | S2 | Recent window vs all-time for the 99% exception-only accuracy | DECIDED 4 Nov 2026: keep all-time, minimum 100 decided |
| 6 | S2 | Default approval deadline | DECIDED 4 Nov 2026: 24 h (placeholder confirmed) |
| 7 | S3 | Who labels the document set, by when? Can a lawyer say whether anonymised real documents may be used before the spec 17.2 gates clear? (`docs/labelling-plan.md`) | Open. `npm run evals` fails by design until `fixtures/labelled/` has documents |
| 8 | S4 | Scanned PDF and image scoring | DECIDED 4 Nov 2026: stay flagged for a person in this build; text PDFs score via unpdf. Revisit after the pilot |
| 9 | S6 | Should leaving practice mode be an approval event instead of an admin action? | DECIDED 4 Nov 2026: stays an admin action |
| 10 | S7 | Who may set the organisation-wide margin threshold? | DECIDED 4 Nov 2026: admin only; the quoter sets it per quote |
| 11 | S8 | Who may start research or put a node forward? | DECIDED 4 Nov 2026: any member; decision on the card |
| 12 | S8 | First-run mapping shows departments as Active. Confirm? | DECIDED 4 Nov 2026: shown as Active |
| 13 | S9 | Observer levels: low-confidence count, correction rate, minimum sample | PARTLY DECIDED 4 Nov 2026: min sample 20, correction rate 20%, low-confidence count 5 (recommended starting levels, set per organisation). Edit rate and repeated-failure count still open |
| 14 | S11 | Status tokens (warning, amber, grey): approve values | DECIDED 4 Nov 2026: keep placeholders until real colours are chosen |
| 15 | S11 | Feedback: where does the one-click feedback go (address, form, in-app)? | PARTLY DECIDED 4 Nov 2026: goes by email to the founder. Need the feedback address; not built |
| 16 | S11 | Money at risk: multiply margin change by quantity once quotes carry it. You said "sure" | DECIDED 4 Nov 2026: yes, multiply once quotes carry quantity. Not built; margin is per unit until then |
| 17 | S11 | ms and zh strings need a native-speaker review | DECIDED 3 Nov 2026: leave for now; `TODO-TRANSLATE` stays |
| 18 | S12 | Sign-up and accept-invitation pages are missing, so real invitations cannot work yet | APPROVED 4 Nov 2026 as a follow-up build task (outside Sessions 0-14). Not built yet |
| 19 | S12 | One long page per tab, or sub-tabs on Business? | DECIDED 4 Nov 2026: one long page |
| 20 | S13 | Reader for the inbound Gmail inbox that calls `receiveForwarded` (needs your Google OAuth setup) | DECIDED 4 Nov 2026: later, with hosting and your Google OAuth setup. Not built |
| 21 | S14 | Staging copy of the app (fake data only); repeat the rollback drill there | Host decided (A2, Neon Singapore). Staging still not set up |
| 22 | S14 | Backup and restore: daily backups, restore in about 4 h, lose at most 1 day | Proposed, not built or drilled |
| 23 | S14 | Ops console (staff sign-in and screen) | DECIDED 3 Nov 2026 (section D): skipped; support access is the logged function only |
| 24 | S14 | Real-data guard covers email addresses in text and email files only; PDFs, spreadsheets and images are not checked | DECIDED 3 Nov 2026 (section D): kept as is; no upload checkbox |
| 25 | S14 | Error wording and support contact next to the reference | DECIDED 3 Nov 2026 (section D): left as is |
| 26 | S14 | Tests for the 500 error path and the `error.reported` audit entry; onboarding checklist checked in a browser | 500 path and `error.reported` audit tests DONE 4 Nov 2026 (`tests/release.test.ts`). Browser check of the onboarding checklist still yours |
| 27 | S14 | Everything on `PILOT_CHECKLIST.md` (lawyer, provider terms, partner agreements, accuracy, penetration test) | All unchecked, for people to sign |

## B. Master.md "Open decisions" and current status
- Pricing model, margin targets, cost per customer: open
- Launch accuracy thresholds: set 3 Nov 2026 (0.99 sensitive fields, 0.70 item), to be tuned in testing
- Jev confidence threshold: 0.70 (2 Nov 2026)
- Cost cap per workflow run: admin setting, default unset (no cap)
- Audit log retention period: open
- Invitation expiry: see A3
- Two-admin recommendation: built as a warning only (D16)
- Glossary governance and review rules: open
- Interface layout (four tabs): confirmed 3 Nov 2026 for the shell, Inbox and cards
- Ledger status tokens: see A14
- 3D intro animation: not built, undecided
- Mobile layout of the business diagram: open
- Notification channel for background research: open
- WhatsApp access route and API terms: open (flag OFF)
- Penetration test timing: open
- Keyboard shortcuts: after the first pilot
- Model routing by difficulty (D26): not allowed until decided
- Per-organisation trained models (D27): not before Stage C
- Training on money and commitment items, even derived: open, needs counsel

## C. Decided in Session 11 (for the record)
- Deadlines show in UTC.
- Money at risk starts as: margin change, else price change, else none. Groups sort by largest amount, then nearest deadline.

## D. Decided / proposed in Session 14 (3 Nov 2026)
- Staging: a second, private copy of the app with fake data only. Set up when the cloud host is chosen; the rollback drill is repeated there before the Stage B gate is ticked.
- Backup and restore (PROPOSED, founder said go with it): host owner (the founder for now) turns on daily backups; restore target about 4 hours; at most one day of data lost. Not built or drilled.
- Real-data guard: keep the email-address screen only. No upload declaration for now.
- Ops console (staff sign-in and screen): skipped for now. Support access stays the logged function `openSupportSession`.
- Error wording and support contact: left as is.
