import { expect, test } from 'vitest';
import { createTenant, TenantDal } from '../tenancy/dal.ts';
import { FLAGS, isEnabled, setFlag } from '../config/flags.ts';
import { listAudit } from '../audit/audit.ts';
import { appDb } from './helpers.ts';

test('every flag defaults OFF, except the two for the helpers machines (ON while the founder tests, 15 Nov 2026) and autopilot (ON, 18 Nov 2026), and an admin choice to switch those off is kept', async () => {
  const db = await appDb();
  const dal = new TenantDal(db, await createTenant(db, 'A'));
  expect(FLAGS).toHaveLength(10);
  for (const f of FLAGS) expect(await isEnabled(dal, f), f).toBe(f === 'machine_portals' || f === 'machine_computer' || f === 'autopilot' || f === 'compliance'); // compliance ON by default from 23 Nov 2026
  await setFlag(dal, 'machine_portals', false, 'test');
  expect(await isEnabled(dal, 'machine_portals')).toBe(false); // switched off on purpose: stays off
});

test('flag changes are audited and scoped per tenant', async () => {
  const db = await appDb();
  const a = new TenantDal(db, await createTenant(db, 'A'));
  const b = new TenantDal(db, await createTenant(db, 'B'));
  await setFlag(a, 'hr', true, 'admin1');
  await setFlag(a, 'hr', false, 'admin1');
  expect(await isEnabled(b, 'hr')).toBe(false);
  const log = await listAudit(a);
  expect(log.map((e) => e.after)).toEqual([{ enabled: true }, { enabled: false }]);
  expect(log[0]).toMatchObject({ actor: 'admin1', action: 'flag.set', entity: 'flag:hr' });
});
