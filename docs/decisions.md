# Decisions (one line each)

- TypeScript on Node 24: one language for the API and the browser app; strict types catch tenant_id slips.
- Postgres: real roles, grants and triggers are needed for the append-only audit log.
- PGlite (in-process Postgres) for tests: enforces real grants and triggers with no install or Docker; CI stays simple.
- Vitest: test runner, fast and TypeScript-native with no config.
- ESLint + typescript-eslint, `tsc --noEmit`: lint and typecheck.
- GitHub Actions for CI: runs `npm run check`; swap if the founder picks another host.
- No ORM: a small whitelisted data-access layer (`tenancy/dal.ts`) keeps tenant scoping in one place.
- Web framework: NOT chosen yet; web/ is a static placeholder until Session 11.
- `design/tokens.json` already sits in the repo at its final location; left unchanged.
- Neon (managed Postgres) proposed by founder as host: supports roles, grants and triggers; confirm region and DPA/data-residency before real data (spec 17.2).
