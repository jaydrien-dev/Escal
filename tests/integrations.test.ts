import { expect, test } from 'vitest';
import { approve } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { setFlag } from '../config/flags.ts';
import {
  accountingStub, applyDriveExport, callOut, connect, driveReference, enableEmailForwarding, eInvoicingStub,
  listConnections, receiveForwarded, requestDriveExport, revoke, type Net,
} from '../integrations/integrations.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { fixture, fixtureAssist, storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

const recorder = () => { const calls: unknown[][] = []; const net: Net = { async request(...a) { calls.push(a); return { ok: true }; } }; return { net, calls }; };

test('an email sent to the forwarding address ingests end to end; wrong or revoked addresses are refused', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const to = await enableEmailForwarding(a, 'Inbox@Gmail.com');
  const st = storage(), assist = fixtureAssist(a);
  const r = await receiveForwarded(db, st, assist, pendingRouter, { to, filename: 'multi-supplier.eml', bytes: fixture('multi-supplier.eml') });
  expect(r.extractions[r.ingested.id].records).toHaveLength(3);
  expect(r.route).toMatchObject({ routed: false }); // a person decides until Jev routes it

  const bad = to.replace(/.@/, (m) => (m[0] === 'x' ? 'y' : 'x') + '@');
  await expect(receiveForwarded(db, st, assist, pendingRouter, { to: bad, bytes: fixture('pasted.txt') })).rejects.toThrow('Unknown forwarding address');
  const [c] = await listConnections(a.dal);
  await revoke(a, c.id);
  await expect(receiveForwarded(db, st, assist, pendingRouter, { to, filename: 'x.eml', bytes: fixture('amendment.eml') })).rejects.toThrow('Unknown forwarding address');
  expect(to).toMatch(/^inbox\+[0-9a-f-]{36}\.[0-9a-f]{48}@gmail\.com$/);
  const again = await enableEmailForwarding(a, 'Inbox@Gmail.com'); // a new address works, the old one stays dead
  expect(again).not.toBe(to);
});

test('a Drive export waits for approval, then works on synthetic data, once', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const { net, calls } = recorder();
  await connect(a, 'google_drive', ['drive.readonly', 'drive.file']);
  const id = await requestDriveExport(a, { filename: 'prices.csv', content: 'item,price\nWIDGET-A,3.8\n' }, 'source_document:synthetic');
  await expect(applyDriveExport(a, net, id)).rejects.toThrow('not been approved');
  await approve(a, id);
  await expect(applyDriveExport(a, net, id)).rejects.toThrow('switched off'); // third_party_send is OFF
  await setFlag(a.dal, 'third_party_send', true, 'admin');
  await applyDriveExport(a, net, id);
  expect(calls).toEqual([['google_drive', 'create', { filename: 'prices.csv', content: 'item,price\nWIDGET-A,3.8\n' }]]);
  await expect(applyDriveExport(a, net, id)).rejects.toThrow('already sent');
  expect((await listAudit(a.dal)).map((e) => e.action)).toContain('connection.export_sent');
});

test('scopes are least-privilege: reading needs only drive.readonly, writing needs drive.file', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const { net, calls } = recorder();
  await connect(a, 'google_drive'); // default = read only
  expect((await listConnections(a.dal))[0].scopes).toEqual(['drive.readonly']);
  await driveReference(a, net, 'file1');
  await expect(callOut(a, net, 'google_drive', 'drive.file', 'create', {})).rejects.toThrow('permission');
  await expect(connect(a, 'google_drive', ['drive.everything'])).rejects.toThrow('Unknown permission');
  expect(calls).toHaveLength(1);
});

test('with WhatsApp and accounting flags OFF, nothing goes out', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const { net, calls } = recorder();
  await expect(connect(a, 'whatsapp')).rejects.toThrow('switched off');
  await expect(callOut(a, net, 'whatsapp', 'messages', 'send', {})).rejects.toThrow('switched off');
  await expect(accountingStub(a, net, 'list')).rejects.toThrow('not in this build');
  await expect(eInvoicingStub(a, net, 'submit')).rejects.toThrow('not in this build');
  // even with the flags ON the stubs refuse
  await setFlag(a.dal, 'accounting', true, 'admin');
  await setFlag(a.dal, 'e_invoicing', true, 'admin');
  await expect(accountingStub(a, net, 'list')).rejects.toThrow('not in this build');
  await expect(eInvoicingStub(a, net, 'submit')).rejects.toThrow('not in this build');
  expect(calls).toEqual([]);
});

test('revoking stops calls at once; only an admin can revoke; it is audited', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const { net, calls } = recorder();
  const id = await connect(a, 'google_drive');
  await driveReference(a, net, 'f');
  const emp = await addMember(db, a, 'e@x.test', 'employee');
  const { authenticate } = await import('../accounts/accounts.ts');
  await expect(revoke(await authenticate(db, emp.token), id)).rejects.toThrow('admin only');
  await revoke(a, id);
  await expect(driveReference(a, net, 'f')).rejects.toThrow('not connected');
  expect(calls).toHaveLength(1);
  expect((await listAudit(a.dal)).filter((e) => e.action === 'connection.revoked')).toHaveLength(1);
});

test('connections are per tenant', async () => {
  const db = await appDb();
  const { actor: a } = await org(db, 'a@x.test');
  const { actor: b } = await org(db, 'b@x.test');
  const { net } = recorder();
  await connect(a, 'google_drive');
  await expect(driveReference(b, net, 'f')).rejects.toThrow('not connected');
});
