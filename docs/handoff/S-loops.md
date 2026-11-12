# Loop skeleton and Strategy folded into Admin (12 Nov 2026)

## Built
- Strategy is now part of Admin: six helpers. Planning requests route (Jev label `plan`) to the Admin helper and its workspace; recommendations stay approval items. Earlier `strategy` rows are read as Admin.
- `agents/loops.ts`: register a `Loop` (id, helper, title, interval, usesModel, look). `runLoops` runs on the one-minute sweep. Findings need a key, a reason and a source; the same key is not raised twice while open or snoozed; at most 10 new alerts per pass; a failing loop is audited and the others carry on.
- `loop_alerts` table (schema, idempotent migration, DAL whitelist, export, live topic). Inbox shows alerts in the three lanes with Done and "Remind me in 3 days". Business page lists the checks with an on/off switch (admin).
- No loop is registered yet.

## Tested
- tests/loops.test.ts (7): raise once, quiet pass, cap, missing source dropped, done and snooze and repeat, model loop off by default and its runs written down, paused helper, switched off, a throwing loop, tenant isolation, Inbox and Business pages.
- Live Jev routing eval after the label change: routing 56/56 answered, 98%.

## Not tested
- The daily-ceiling stop for a model loop (it calls `mayRunAutomatically`, which is tested elsewhere).
- Anything in a real browser.

## Questions for the founder
- Which helper loops to register first (suggested: stuck clients, overdue tasks, expiring dates; all need no model).
- Working days and holidays per organisation (business days are Monday to Friday only for now).
- ms and zh strings are marked TODO-TRANSLATE.
