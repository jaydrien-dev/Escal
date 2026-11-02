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
- Passwords: argon2id via built-in `node:crypto` (OWASP minimum cost); no dependency added. Min length 10 (placeholder).
- TOTP (RFC 6238) written in ~25 lines on `node:crypto`; an MFA library is not worth a dependency.
- Sessions: random secret, only its SHA-256 stored; token is `tenant_id.secret` so no cross-tenant lookup is needed. Idle timeout checked on every request.
- Sign-in email lookup (`findLogin`, returns ids only) is the one cross-tenant query; `profiles.email` is globally unique (one organisation per profile).
- Last-admin rule: service check plus a Postgres trigger on `memberships` and `profiles`, serialised by an advisory lock per organisation.
- Invite expiry (72 h) and idle timeout (30 min) are placeholders in `CONFIG`; both TBD for the founder.
- Promotion to admin is an accepted offer (founder, spec 9A.3.2); suspended profiles are reinstated by an admin (founder).
