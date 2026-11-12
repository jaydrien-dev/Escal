# Loop engineering for the helpers, and Strategy folded into Admin (12 Nov 2026)

## Built
- Strategy is part of Admin: six helpers. Planning requests route (Jev label `plan`) to the Admin helper's workspace; its recommendations are still approval items. Old `strategy` rows read as Admin.
- The loop engine (`agents/loops.ts`) follows CLAUDE.md "Loop Engineering Operating Rules":
  1. Plan and state: every pass is a `loop_runs` row with its steps (look, check, hand over, verify); a cut-off pass is closed as failed. A plain check that finds nothing writes nothing; a model check is recorded before it starts.
  2. Execute and observe: a check gets a read-only toolbox limited to the tables it declared, all on `READABLE` (no memory, documents, audit log). After handing over, the platform reads the alerts back; that is the proof.
  3. Maker-checker: the engine (plain code) accepts a finding only with a reason and a source that resolves to a real record of this organisation.
  4. Circuit breakers: failure once, tried again; second in a row, stopped, one urgent alert; `NeedsPerson` stops at once; a stopped check waits for an admin to turn it back on. Never a third try.
  5. Compounding memory: "Not useful" mutes that finding for good; counts show in Settings.
- Six standing checks, none uses the model (`agents/standing.ts`): Sales: unanswered client email, clients gone quiet. Admin: prices about to end, unreadable mailbox. Secretary: meeting action items past their date. Builder: helper jobs that failed. Research and Marketing have none, on purpose.
- Settings > helpers lists, per helper, each check with its goal, what it reads, on/off/stopped, last pass, and what no check can do. Inbox alerts sit in the three lanes with Done, Remind me in 3 days, Not useful.

## What a helper can do on its own (and cannot)
- Can: read the listed tables, put an alert in the Inbox. Nothing else.
- Cannot: send, approve, change a record, read memory or documents, use the model unless an admin turned that check on (none of the six use it).
- Chat jobs (`agents/team.ts`) are separate: they start when a person asks, read only, and report.

## Tested
- tests/loops.test.ts (11) and tests/standing.test.ts (8), each rule proved; full `npm run check`.
- Live Jev routing eval after the label change: 56/56 answered, 98%.

## Not tested
- Anything in a real browser; the daily-ceiling stop for a model check (none exists yet).
- Running for days: the one-minute sweep is the only trigger.

## Questions for the founder
- Thresholds (placeholders in `config/asks.ts`): 2 business days unanswered, 5 quiet, price flagged 7 days before it ends, failed jobs shown for 3 days, stop after 2 failures.
- Working days and holidays per organisation (business days are Monday to Friday only).
- Which model-using checks, if any, to add next (each would be off until an admin turns it on).
- ms and zh strings are marked TODO-TRANSLATE.
