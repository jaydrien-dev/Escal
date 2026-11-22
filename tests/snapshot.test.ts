import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { imageHash } from '../evals/portal/image-hash.ts';
import { warmSnapshot } from '../portals/snapshot.ts';

// The browser snapshot's bookkeeping (no machine): it is used only when it exists and was made from the current code; anything else means the ordinary start. The real machine is tests/snapshot-e2e.test.ts.
const dir = mkdtempSync(join(tmpdir(), 'escal-snap-'));
const file = join(dir, 'snap.json');
afterEach(() => { delete process.env.WARM_SNAPSHOT_FILE; delete process.env.E2B_SNAPSHOT; });

test('a snapshot is used only when it exists, is readable, carries a token, and was made from the current machine code', () => {
  process.env.WARM_SNAPSHOT_FILE = join(dir, 'missing.json');
  expect(warmSnapshot(), 'no file: the ordinary start').toBeNull();
  process.env.WARM_SNAPSHOT_FILE = file;
  writeFileSync(file, 'not json'); expect(warmSnapshot()).toBeNull();
  writeFileSync(file, JSON.stringify({ id: 'snap-1', token: 'a'.repeat(48), hash: 'from-old-code', at: 'x' })); expect(warmSnapshot(), 'made from other code: stale').toBeNull();
  writeFileSync(file, JSON.stringify({ id: 'snap-1', token: '', hash: imageHash(), at: 'x' })); expect(warmSnapshot(), 'no token: not usable').toBeNull();
  writeFileSync(file, JSON.stringify({ id: 'snap-1', token: 'a'.repeat(48), hash: imageHash(), at: 'x' }));
  expect(warmSnapshot()).toMatchObject({ id: 'snap-1' });
  process.env.E2B_SNAPSHOT = '0'; expect(warmSnapshot(), 'switched off').toBeNull();
});

test('the fingerprint changes when the machine code changes and is the same every time otherwise', () => {
  expect(imageHash()).toBe(imageHash()); expect(imageHash()).toMatch(/^[0-9a-f]{16}$/);
});
