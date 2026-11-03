# Runbook (early version, Stage A: synthetic data only)

## Setup
1. Node 24+, Postgres. `npm install`.
2. Copy `.env.example` to `.env` and fill in keys (never commit `.env`). Set `NODE_ENV=production` so cookies are `Secure`.
3. Apply `tenancy/schema.ts` as the table owner. Run the app as a role in `escal_app` (no UPDATE/DELETE on `audit_log`).
4. `npm run check` must pass before every deploy. Feature flags are all OFF by default; leave them OFF.
5. Do not load real customer data (`config/stage.ts`, `PILOT_CHECKLIST.md`).

## When something goes wrong
1. Ask the customer for the reference on the error page (`ERR-XXXXXXXX`).
2. Find it: the server log line starting with that reference (system errors), and the customer's audit log entry `error.reported` (entity `error:<ref>`). The audit entry has the reference and error kind only.
3. Decide: customer-caused (kind `user`) or ours (kind `system`). For ours, open `openSupportSession` (below) only if you must look at their data.
4. Nothing is auto-sent, so a failed step never means a message went out. Check the Inbox for what is still waiting.
5. Stop a bad workflow: Business tab, pause it, or an admin with MFA rolls it back.
6. Switch off an outside connection: Settings, Revoke (takes effect at once), or turn off `third_party_send`.

## Rollback
- Workflow: an admin with MFA rolls back one step to the previous approved version (`rollback` in `workflows/engine.ts`). Versions are never deleted. The run in flight stops with "no longer live".
- App release: redeploy the previous build. The schema only moves forward; do not drop columns in a release you may need to roll back.
- Data: no restore procedure exists yet (**open**: backup and restore, see handoff S14).
- Drill: `npm run drill -- --write` and read `docs/runbook/rollback-drill.md`. Repeat it in staging before ticking the Stage B gate.

## Support access
- Our staff open a customer's data only with `openSupportSession(db, staffId, tenantId, reason)` in `support/access.ts`. It writes `support.access` (staff, reason) to that customer's audit log first. No reason, no access.
- Customers can see these entries in their audit log. Staff sign-in for an ops console is not built; until it is, access is by an engineer with database credentials, and each use must still go through this function.
- Never copy customer data out of an environment.
