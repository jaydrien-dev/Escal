import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';

// A copy of the whole database as one file, made while the app runs (copying the live folder by hand can catch it half-written).
// Keeps the newest `keep` copies. The uploaded files in STORAGE_ROOT are not in it: back that folder up with the disk (docs/DEPLOY.md).
export async function backupNow(db: PGlite, dir: string, keep = 7, now = new Date()): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `escal-${now.toISOString().replace(/[:.]/g, '-')}.tar.gz`);
  writeFileSync(file, Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()));
  const old = readdirSync(dir).filter((f) => /^escal-.*\.tar\.gz$/.test(f)).sort().slice(0, -keep);
  for (const f of old) rmSync(join(dir, f));
  return file;
}

// ponytail: every BACKUP_HOURS (default 24) from start-up and once at start; point-in-time restore would need a real Postgres.
export function startBackups(db: PGlite, dir: string, hours: number, keep: number): () => void {
  const run = () => backupNow(db, dir, keep).then((f) => console.log(`Backup written: ${f}`), (e) => console.error('Backup failed:', e));
  void run();
  const t = setInterval(() => void run(), hours * 3_600_000);
  t.unref();
  return () => clearInterval(t);
}
