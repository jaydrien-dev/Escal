# Rollback drill

- Run: 2026-11-03T13:28:42.652Z
- Where: **local, in-process database with synthetic data. This is NOT a staging environment.** No staging environment exists yet (see handoff S14, question 1). Repeat this drill there before ticking the Stage B rollback gate.
- Command: `npm run drill -- --write` (code: `ops/rollback-drill.ts`, also run by `tests/release.test.ts`)
- Result: all checks passed

- [x] Version 2 is live after an admin approved it
- [x] One-step rollback makes version 1 live again
- [x] Both versions are kept (v1 active, v2 retired)
- [x] Rollback is in the audit log
- [x] Audit log lost nothing (entries only grew)
- [x] Approvals lost nothing
- [x] The run started before rollback is still on record
- [x] The restored version runs and still waits for approval
- [x] Another organisation was not touched
- [x] The audit log still refuses edits after rollback
