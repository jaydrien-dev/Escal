import { mkdtempSync, rmSync } from 'node:fs';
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
});
