import { expect, test } from 'vitest';
import { snoozeUntil } from '../web/inboxextras.ts';
import { computerMinutesToday, mayUseComputer, setComputerLimit, setUtcOffset, utcOffsetMinutes } from '../workflows/usage.ts';
import { appDb, org } from './helpers.ts';

test('the helpers\' computer has its own daily cap in minutes; an admin changes it', async () => {
  const db = await appDb();
  const o = await org(db, 'a@x.test');
  expect(await mayUseComputer(o.actor.dal)).toBe(true);
  await o.actor.dal.insert('portal_runs', { id: crypto.randomUUID(), kind: 'computer', goal: 'x', requested_by: o.actor.profileId, status: 'done', sandbox_seconds: 3700, finished_at: new Date().toISOString() });
  expect(await computerMinutesToday(o.actor.dal)).toBeCloseTo(61.7, 0);
  expect(await mayUseComputer(o.actor.dal)).toBe(false); // 60 minutes by default
  await setComputerLimit(o.actor, 120);
  expect(await mayUseComputer(o.actor.dal)).toBe(true);
  await expect(setComputerLimit(o.actor, 0)).rejects.toThrow();
});

test('"tomorrow morning" is 8:00 where the business is', async () => {
  const fri = new Date(Date.UTC(2026, 10, 13, 20, 0)); // 04:00 on Saturday in Kuala Lumpur
  expect(snoozeUntil('tomorrow', fri, 480).toISOString()).toBe('2026-11-15T00:00:00.000Z'); // Sunday 08:00 there
  expect(snoozeUntil('tomorrow', fri).toISOString()).toBe('2026-11-14T08:00:00.000Z'); // no offset: as before
  const db = await appDb();
  const o = await org(db, 'b@x.test');
  await setUtcOffset(o.actor, 8);
  expect(await utcOffsetMinutes(o.actor.dal)).toBe(480);
  await expect(setUtcOffset(o.actor, 20)).rejects.toThrow();
});
