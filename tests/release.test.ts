import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { AddressInfo } from 'node:net';
import { acceptInvite, invite, login } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { onboardingSteps } from '../accounts/onboarding.ts';
import { updateOrganisation } from '../accounts/organisation.ts';
import { listAudit } from '../audit/audit.ts';
import { ingest } from '../ingestion/ingest.ts';
import { drill } from '../ops/rollback-drill.ts';
import { openSupportSession } from '../support/access.ts';
import { listen } from '../web/server.ts';
import { fixture, storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

const done = async (a: Parameters<typeof onboardingSteps>[0]) => (await onboardingSteps(a)).filter((s) => s.done).map((s) => s.step);

test('onboarding steps follow spec 9A.5 and are read from records', async () => {
  const db = await appDb();
  const { actor: admin } = await org(db);
  expect(await done(admin)).toEqual(['org']);
  // Nothing about country, languages or thresholds is asked up front: setting them does not move any step.
  await updateOrganisation(admin, { country: 'MY', languages: ['en', 'ms'], approval_rules: { money: 'always' }, settings: { margin_threshold: 0.1 } });
  expect(await done(admin)).toEqual(['org']);
  await admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'mailbox', scopes: ['read'] });
  expect(await done(admin)).toEqual(['org', 'mailbox']);
  const token = await invite(admin, 'e@x.test', 'employee');
  expect(await done(admin)).toEqual(['org', 'mailbox', 'invites']);
  await acceptInvite(db, token, { name: 'E', password: PW, consent: true });
  expect(await done(admin)).toEqual(['org', 'mailbox', 'invites', 'accepted']); // workflow stays off until an admin approves one
});

test('real contact data is refused; reserved test domains are accepted', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const st = storage();
  const real = Buffer.from('From: someone@acme-trading.com\nSubject: price\n\nHello');
  await expect(ingest(actor, st, { filename: 'a.eml', bytes: real })).rejects.toThrow(/synthetic test data only/);
  await expect(ingest(actor, st, { filename: 'a.txt', bytes: Buffer.from('mail bob@gmail.com') })).rejects.toThrow(/synthetic/);
  expect(await actor.dal.find('source_documents')).toHaveLength(0); // nothing stored
  await expect(ingest(actor, st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') })).resolves.toMatchObject({ duplicate: false });
});

test('support access is written to the customer audit log, and needs a reason', async () => {
  const db = await appDb();
  const { actor, tenantId } = await org(db);
  await expect(openSupportSession(db, 'staff1', tenantId, ' ')).rejects.toThrow(/reason/);
  await openSupportSession(db, 'staff1', tenantId, 'ticket 42');
  const e = (await listAudit(actor.dal)).find((x) => (x as { action: string }).action === 'support.access') as { actor: string; after: { reason: string } };
  expect(e).toMatchObject({ actor: 'support:staff1', after: { reason: 'ticket 42' } });
});

test('an unexpected error shows plain English and a reference that is findable', async () => {
  const db = await appDb();
  const server = await listen(db, storage(), 0);
  const port = (server.address() as AddressInfo).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/login`, { method: 'PUT' });
    const body = await res.text();
    expect(body).toMatch(/Reference: ERR-[0-9A-F]{8}/);
    expect(body).not.toMatch(/\.ts:\d+/);
  } finally { server.close(); }
});

test('a 500 for a signed-in user shows the reference and writes error.reported with no message text', async () => {
  const db = await appDb();
  const { actor, secret } = await org(db);
  const { id } = await ingest(actor, storage(), { filename: 'note.txt', bytes: Buffer.from('plain synthetic note') });
  const token = await login(db, 'a@x.test', PW, totpNow(secret));
  const server = await listen(db, storage(), 0); // empty storage: reading the stored file throws a non-user error
  const port = (server.address() as AddressInfo).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/sources/${id}`, { headers: { cookie: `escal_session=${encodeURIComponent(token)}` } });
    const body = await res.text();
    expect(res.status).toBe(500);
    const ref = body.match(/Reference: (ERR-[0-9A-F]{8})/)?.[1];
    expect(ref).toBeTruthy();
    expect(body).not.toMatch(/ENOENT/);
    const e = (await listAudit(actor.dal)).find((x) => (x as { action: string }).action === 'error.reported') as { entity: string; after: Record<string, unknown> };
    expect(e).toMatchObject({ entity: `error:${ref}`, after: { ref, kind: 'system' } });
    expect(Object.keys(e.after).sort()).toEqual(['kind', 'ref']);
  } finally { server.close(); }
});

test('the rollback drill passes', async () => {
  const { failed } = await drill();
  expect(failed).toEqual([]);
});
