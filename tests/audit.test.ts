import { expect, test } from 'vitest';
import { createTenant, TenantDal } from '../tenancy/dal.ts';
import { appendAudit } from '../audit/audit.ts';
import { appDb, asOwner } from './helpers.ts';

async function seeded() {
  const db = await appDb();
  const dal = new TenantDal(db, await createTenant(db, 'A'));
  await appendAudit(dal, { actor: 'u1', action: 'test', entity: 'x' });
  return db;
}

test('app role: UPDATE and DELETE rejected by grants', async () => {
  const db = await seeded();
  await expect(db.query("UPDATE audit_log SET actor = 'z'")).rejects.toThrow(/permission denied/);
  await expect(db.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
});

test('owner: UPDATE, DELETE and TRUNCATE rejected by trigger', async () => {
  const db = await seeded();
  await asOwner(db);
  await expect(db.query("UPDATE audit_log SET actor = 'z'")).rejects.toThrow(/append-only/);
  await expect(db.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  await expect(db.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
});
