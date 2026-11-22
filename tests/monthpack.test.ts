import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { fileOutput, filingCsv, monthPackAlert, monthView, previousMonth } from '../agents/filing.ts';
import type { AlertRow } from '../agents/loops.ts';
import { addMember, appDb, org } from './helpers.ts';

// These tests cover the privacy layer, which is OFF by default (founder, 15 Nov 2026); they run with it switched on (PRIVACY_RULES=1).
beforeAll(() => { process.env.PRIVACY_RULES = '1'; }); afterAll(() => { delete process.env.PRIVACY_RULES; });

// The month's pack: what was filed in a month, by kind, as a page and a spreadsheet; and in the first days of the next month one alert says it is ready.
async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  await fileOutput(admin, { kind: 'quote', ref: `quote:${randomUUID()}`, title: 'Quote for Acme', folder: 'Clients/Acme/Quotes' });
  await fileOutput(admin, { kind: 'quote', ref: `quote:${randomUUID()}`, title: 'Quote for Beta', folder: 'Clients/Beta/Quotes' });
  await fileOutput(admin, { kind: 'checkin', ref: `message:${randomUUID()}`, title: 'Check-in for Acme', folder: 'Clients/Acme/Check-ins' });
  await fileOutput(admin, { kind: 'document', ref: `source_document:${randomUUID()}`, title: 'Price list.pdf', folder: 'Documents/pdf' });
  return { admin, employee };
}
const thisMonth = new Date().toISOString().slice(0, 7);
const firstOfNext = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 2));

test('the month view counts what was filed in that month by kind, only what the person may see (an employee gets no documents), and another month is empty', async () => {
  const { admin, employee } = await setup();
  const a = await monthView(admin, thisMonth);
  expect(a.total).toBe(4);
  expect(a.byKind.map((k) => [k.kind, k.n])).toEqual([['quote', 2], ['checkin', 1], ['document', 1]]);
  const e = await monthView(employee, thisMonth);
  expect(e.total).toBe(3);
  expect(e.byKind.some((k) => k.kind === 'document')).toBe(false);
  expect((await monthView(admin, '2020-01')).total).toBe(0);
  await expect(monthView(admin, 'last month')).rejects.toThrow(/Choose a month/);
  const csv = filingCsv(a);
  expect(csv).toContain('QUO-');
  expect(csv).toContain('CHK-');
  expect(csv.split('\n').filter(Boolean)).toHaveLength(5); // header and four rows
});

test('on the first days of the next month one alert says the pack is ready, linked to the page; not later in the month, not twice, and nothing private is counted', async () => {
  const { admin } = await setup();
  expect(previousMonth(firstOfNext)).toBe(thisMonth);
  expect(await monthPackAlert(admin.dal, new Date(Date.UTC(firstOfNext.getUTCFullYear(), firstOfNext.getUTCMonth(), 20)))).toBe(false); // too late in the month
  expect(await monthPackAlert(admin.dal, firstOfNext)).toBe(true);
  expect(await monthPackAlert(admin.dal, firstOfNext)).toBe(false); // once
  const [al] = await admin.dal.find<AlertRow>('loop_alerts', { loop: 'month_pack' });
  expect(al).toMatchObject({ agent: 'admin', status: 'open', link: `/filing/month?m=${thisMonth}`, lane: 'notes' });
  expect(al.summary).toContain('3 things were filed'); // the document is not counted: it is for admins only
});
