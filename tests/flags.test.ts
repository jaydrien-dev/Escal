import { expect, test } from 'vitest';
import { createTenant, TenantDal } from '../tenancy/dal.ts';
import { FLAGS, isEnabled, setFlag } from '../config/flags.ts';
import { listAudit } from '../audit/audit.ts';
import { appDb } from './helpers.ts';

test('every flag defaults OFF', async () => {
  const db = await appDb();
  const dal = new TenantDal(db, await createTenant(db, 'A'));
  expect(FLAGS).toHaveLength(6);
  for (const f of FLAGS) expect(await isEnabled(dal, f)).toBe(false);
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
