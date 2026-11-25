import { registerStandingLoops } from '../agents/standing.ts';
import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { fileURLToPath } from 'node:url';
import { authenticate, confirmMfa, login, signUp, startMfa } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { SCHEMA } from '../tenancy/schema.ts';
import { migrate } from '../tenancy/migrations.ts';
import { listen } from '../web/server.ts';
import { startBackups } from './backup.ts';
import { openPostgres, type Db } from './postgres.ts';

// `npm start`: the real app on your own computer, with a database that is kept between runs (founder, 11 Nov 2026: to try Google and Microsoft sign-in
// on http://localhost:3000). The database is an in-process Postgres kept in DATA_DIR (default ./data), so there is nothing to install; the files
// are kept in STORAGE_ROOT (default ./storage). It uses the real model, Jev and sign-in settings from .env. `npm run demo` is still the throwaway one.
//
// First run only: set FIRST_ADMIN_EMAIL, FIRST_ADMIN_PASSWORD (at least 12 characters) and optionally ORG_NAME. The first admin is created, two-step
// sign-in is switched on, and its secret is printed once so you can add it to an authenticator app. Remove the password from .env afterwards.
// ponytail: one process, one database folder. Moving to a managed Postgres (POSTGRES_URL) is a change of driver here, not of the app.
export async function openDatabase(dir: string): Promise<PGlite> {
  mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir);
  await db.waitReady;
  await prepare(db);
  return db;
}
// Tables made if there are none, migrations run (safe every time), then the app drops to its restricted role. Works for the built-in database and for POSTGRES_URL.
export async function prepare(db: Db | PGlite): Promise<void> {
  await db.exec('RESET ROLE');
  const fresh = (await db.query<{ t: string | null }>("SELECT to_regclass('public.tenants')::text AS t")).rows[0].t === null;
  if (fresh) await db.exec(SCHEMA);
  await migrate(db); // safe to run every time
  await db.exec('SET ROLE escal_app'); // the app never runs as the owner, like production
}

export async function firstAdmin(db: Db | PGlite, f: { email: string; password: string; orgName: string }): Promise<{ created: boolean; secret?: string }> {
  await db.exec('RESET ROLE');
  const any = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0].n > 0;
  await db.exec('SET ROLE escal_app');
  if (any) return { created: false };
  await signUp(db, { orgName: f.orgName, name: 'Admin', email: f.email, password: f.password, consent: true });
  const actor = await authenticate(db, await login(db, f.email, f.password));
  const secret = await startMfa(actor);
  await confirmMfa(actor, totpNow(secret));
  return { created: true, secret };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.env.ONBOARDING_LOCK ??= '1'; // Clients stays shut until the business page is filled in (founder, 24 Nov 2026); set ONBOARDING_LOCK=0 to open it
  // POSTGRES_URL: a real Postgres, shared with `npm run worker` (docs/run-locally.md). Without it the built-in database in DATA_DIR, one process only.
  const url = process.env.POSTGRES_URL;
  const db = url ? openPostgres(url, process.env.POSTGRES_ADMIN_URL) : await openDatabase(process.env.DATA_DIR ?? './data');
  if (url) await prepare(db);
  const email = process.env.FIRST_ADMIN_EMAIL, password = process.env.FIRST_ADMIN_PASSWORD;
  if (email && password) {
    const r = await firstAdmin(db, { email, password, orgName: process.env.ORG_NAME ?? 'My business' });
    if (r.created) console.log(`\nFirst admin created: ${email}\nAdd this to an authenticator app (Google Authenticator, Authy, 1Password): ${r.secret}\nOr scan it as: otpauth://totp/Escal:${encodeURIComponent(email)}?secret=${r.secret}&issuer=Escal\nThe app asks for the 6-digit code every time an admin signs in. Now remove FIRST_ADMIN_PASSWORD from .env.\n`);
  } else if ((await (async () => { await db.exec('RESET ROLE'); const n = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0].n; await db.exec('SET ROLE escal_app'); return n; })()) === 0) {
    console.log('\nNo account yet. Put FIRST_ADMIN_EMAIL and FIRST_ADMIN_PASSWORD (12 characters or more) in .env, then run npm start again.\n');
    process.exit(1);
  }
  const root = process.env.STORAGE_ROOT ?? './storage';
  mkdirSync(root, { recursive: true });
  registerStandingLoops(); // the helpers' standing checks; each puts alerts in the Inbox and does nothing else
  const server = await listen(db, { root }, Number(process.env.PORT ?? 3000));
  const hours = Number(process.env.BACKUP_HOURS ?? 24);
  if (hours > 0 && !url) startBackups(db as PGlite, process.env.BACKUP_DIR ?? './backups', hours, Number(process.env.BACKUP_KEEP ?? 7));
  // A host stops the app with SIGTERM: finish the request in hand, close the database cleanly, then exit.
  // The open live-update streams never end by themselves, so they are cut at once (found 24 Nov: the 10 second timer fired first and the database was left open, then damaged).
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK'] as const) process.once(sig, () => { server.close(() => void db.close().finally(() => process.exit(0))); server.closeAllConnections(); setTimeout(() => process.exit(0), 10_000).unref(); });
  console.log(`Escal is running at http://localhost:${(server.address() as { port: number }).port}  (data in ${process.env.DATA_DIR ?? './data'}, files in ${root})`);
}
