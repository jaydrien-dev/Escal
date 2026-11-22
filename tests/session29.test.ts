import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate, login } from '../accounts/accounts.ts';
import { handOver } from '../accounts/handover.ts';
import { acceptRoleOffer, changeRole } from '../accounts/accounts.ts';
import { billFor } from '../config/billing.ts';
import { createClient } from '../chat/clients.ts';
import { exportAll, restoreAll } from '../tenancy/export.ts';
import { addMember, appDb, org, PW } from './helpers.ts';

test('the bill is the recorded usage added up, and has no money figure until the platform sets prices', async () => {
  const db = await appDb(), admin = (await org(db)).actor;
  const now = new Date('2026-11-20T10:00:00Z');
  await admin.dal.insert('portal_runs', { id: randomUUID(), kind: 'computer', goal: 'g', requested_by: 'x', status: 'done', model_calls: 7, sandbox_seconds: 60, created_at: '2026-11-03T09:00:00Z', finished_at: '2026-11-03T09:00:00Z' });
  await admin.dal.insert('portal_runs', { id: randomUUID(), kind: 'computer', goal: 'g', requested_by: 'x', status: 'failed', model_calls: 3, sandbox_seconds: 60, created_at: '2026-11-19T09:00:00Z', finished_at: '2026-11-19T09:00:00Z' });
  delete process.env.BILL_PER_1000_CALLS; delete process.env.BILL_PER_COMPUTER_MINUTE;
  const b = await billFor(admin.dal, '2026-11', now);
  expect(b.calls).toBe(10); // the failed job's calls are used calls too
  expect(b.minutes).toBe(2);
  expect(b.days).toHaveLength(20);
  expect(b.amount).toBeNull();
  process.env.BILL_PER_1000_CALLS = '2'; process.env.BILL_CURRENCY = 'USD';
  try { expect(await billFor(admin.dal, '2026-11', now)).toMatchObject({ amount: 0.02, currency: 'USD' }); } finally { delete process.env.BILL_PER_1000_CALLS; delete process.env.BILL_CURRENCY; }
});

test('an export restores into a new business with new ids and the same links, and nothing is shared with the old one', async () => {
  const db = await appDb(), from = (await org(db, 'a@x.test')).actor, to = (await org(db, 'b@x.test')).actor;
  const { clientId } = await createClient(from, 'Zeta Trading', { email: 'z@client.example.test' });
  const mem = randomUUID(), old = randomUUID();
  const base = { type: 'fact', trust_level: 'employee_provided', author: 'p1', source_reference: 'chat#1' };
  await from.dal.insert('memory_items', { id: old, ...base, value: { v: 1 }, status: 'superseded' });
  await from.dal.insert('memory_items', { id: mem, ...base, value: { v: 2 }, supersedes_id: old });
  await from.dal.insert('prices', { id: randomUUID(), counterparty_id: clientId, item: 'item-one', value: 12, currency: 'USD', unit: 'kg', source_reference: 'seed#1' });
  const { json } = await exportAll(from);
  const done = await restoreAll(to, json);
  expect(done).toMatchObject({ counterparties: 1, prices: 1, memory_items: 2 });
  const [c] = await to.dal.find<{ id: string; name: string }>('counterparties');
  expect(c.name).toBe('Zeta Trading');
  expect(c.id).not.toBe(clientId);
  const [p] = await to.dal.find<{ counterparty_id: string }>('prices');
  expect(p.counterparty_id).toBe(c.id); // the link follows the new id
  expect((await to.dal.find('memory_items')).length).toBe(2);
  expect((await from.dal.find('counterparties')).length).toBe(1); // the old business is untouched
  await expect(restoreAll(to, json)).rejects.toThrow(/empty/); // not into a business that has records
});

test('a handed-over business keeps no access for the old owner', async () => {
  const db = await appDb(), o = await org(db), old = o.actor;
  const m = await addMember(db, old, 'new@x.test', 'employee');
  await expect(handOver(old, m.profileId)).rejects.toThrow(/admin/); // not an admin yet
  expect(await changeRole(old, m.profileId, 'admin')).toBe('offered');
  await acceptRoleOffer(await authenticate(db, m.token));
  await handOver(old, m.profileId);
  await expect(authenticate(db, await login(db, 'a@x.test', PW).catch(() => 'x'))).rejects.toThrow();
  const neo = await authenticate(db, m.token);
  expect((await neo.dal.find<{ status: string }>('profiles', { id: o.profileId }))[0].status).toBe('suspended');
});
