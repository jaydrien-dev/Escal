# Escal (provisional name, spec D25)

Early version. Do not use this name externally until checks clear. Rules: `CLAUDE.md`. Spec: `spec.md`. Build plan: `master.md`.

## Setup
1. Node 24+. `npm install`
2. `cp .env.example .env` (no secrets are committed)
3. `npm run check` runs lint, typecheck and tests.

Tests use in-process Postgres (PGlite), so no database install is needed. Production uses real Postgres: apply `tenancy/schema.ts` and log in as a role that is a member of `escal_app`.

## Layout
`tenancy/` data-access layer (the only place raw SQL is allowed), `audit/` append-only log, `config/` feature flags, `web/` placeholder page, `tests/`. Other folders are reserved for later sessions.

- Ideas the founder wants kept for later: `docs/future-ideas.md` (nothing there is planned until it is moved into `master.md`).
