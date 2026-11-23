import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { backupNow } from '../ops/backup.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { authenticate, login } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { firstAdmin, openDatabase } from '../ops/start.ts';

// `npm start` keeps its database between runs: the account made the first time is there the second time, and nothing is made twice.
test('the database is kept between runs, the first admin is made once with two-step sign-in on, and starting again changes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'escal-start-'));
  try {
    const one = await openDatabase(dir);
    const made = await firstAdmin(one, { email: 'me@example.test', password: 'a long enough password', orgName: 'Mine' });
    expect(made.created).toBe(true);
    expect(made.secret).toMatch(/^[A-Z2-7]{16,}$/);
    await one.close();
    const two = await openDatabase(dir); // a new process, the same folder
    expect((await firstAdmin(two, { email: 'other@example.test', password: 'another long password', orgName: 'Second' })).created).toBe(false);
    const token = await login(two, 'me@example.test', 'a long enough password', totpNow(made.secret!));
    const a = await authenticate(two, token);
    expect(a.role).toBe('admin');
    expect(a.mfaVerified).toBe(true);
    await expect(login(two, 'me@example.test', 'a long enough password')).rejects.toThrow(/mfa/); // an admin cannot sign in without the code
    await two.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000); // opens the database twice: slow when the whole suite runs at once (found 23 Nov: it failed every full run at the 60 s default)

// A backup is one file that restores the whole database; only the newest few are kept.
test('a backup restores the account and old copies are pruned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'escal-bk-'));
  try {
    const db = await openDatabase(join(dir, 'data'));
    await firstAdmin(db, { email: 'me@example.test', password: 'a long enough password', orgName: 'Mine' });
    let last = '';
    for (let i = 0; i < 4; i++) last = await backupNow(db, join(dir, 'bk'), 2, new Date(Date.UTC(2026, 10, 14, i)));
    expect(readdirSync(join(dir, 'bk')).length).toBe(2);
    await db.close();
    const back = new PGlite({ loadDataDir: new Blob([readFileSync(last)]) });
    await back.waitReady;
    expect((await back.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0].n).toBe(1);
    await back.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000); // 17 s alone, over 60 s when the whole suite runs at once: a database dump and restore are slow under load
