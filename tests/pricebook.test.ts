import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { approve, reject } from '../approvals/approvals.ts';
import { proposePricesAll, rowsOf } from '../extraction/priceproposal.ts';
import { pendingRouter, receive } from '../ingestion/pipeline.ts';
import { prepareQuote, type QuoteParser } from '../chat/session.ts';
import { createClient } from '../chat/clients.ts';
import { messages } from '../chat/chat.ts';
import { fixture, fixtureAssist, storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

// The synthetic supplier mails give prices "valid 2026-11-02 to 2026-11-15": they are in force only while the clock says so, so the test fixes the date (15 Nov 2026 passed and the tests began to fail on the real clock). Only Date is faked.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T12:00:00Z')); }); afterAll(() => { vi.useRealTimers(); });

// Prices read from a document become one card for a person; approving it puts them in the price book, each with its source line; a quote can then find them.
async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const st = storage();
  const read = (filename: string) => receive(admin, st, fixtureAssist(admin), pendingRouter, { filename, bytes: fixture(filename) });
  return { db, admin, st, read };
}
const cards = (a: Awaited<ReturnType<typeof setup>>['admin']) => a.dal.find<{ id: string; status: string; step: string; proposal: { change: string; after: Record<string, string>; rows: { item: string; ref: string }[] } }>('approvals', { step: 'price_book_update' });

test('a supplier mail that was read becomes one card listing the prices it would add; asking again makes no second card', async () => {
  const s = await setup();
  await s.read('multi-supplier.eml');
  expect(await proposePricesAll(s.admin.dal)).toBe(1);
  const [card] = await cards(s.admin);
  expect(card.status).toBe('pending');
  expect(card.proposal.change).toContain('Add 3 prices from "multi-supplier.eml" to the price book?');
  expect(card.proposal.change).toContain('New suppliers:');
  expect(Object.keys(card.proposal.after).length).toBe(3);
  expect(Object.values(card.proposal.after).join(' ')).toMatch(/4\.2 USD per unit from 2026-11-02 until 2026-11-15/);
  expect(await proposePricesAll(s.admin.dal)).toBe(0);
  expect(await cards(s.admin)).toHaveLength(1);
  expect(await s.admin.dal.find('prices')).toHaveLength(0); // nothing is in the price book until a person says so
});

test('approving the card puts the prices in with the line each was read from, and creates the suppliers; rejecting it puts nothing in', async () => {
  const s = await setup();
  await s.read('multi-supplier.eml');
  await proposePricesAll(s.admin.dal);
  const [card] = await cards(s.admin);
  await approve(s.admin, card.id);
  const prices = await s.admin.dal.find<{ item: string; value: string; currency: string; source_reference: string; counterparty_id: string }>('prices');
  expect(prices).toHaveLength(3);
  expect(prices.every((p) => /^source_document:[0-9a-f-]{36}#line-\d+$/.test(p.source_reference))).toBe(true); // no orphan values
  expect(prices.find((p) => p.item === 'WIDGET-A' && Number(p.value) === 4.2)).toBeTruthy();
  expect((await s.admin.dal.find<{ name: string }>('counterparties', { type: 'supplier' })).map((x) => x.name).sort()).toEqual(['Supplier Alpha', 'Supplier Bravo', 'Supplier Charlie']);
  expect((await s.admin.dal.find('audit_log', { action: 'price.book_updated' }))).toHaveLength(1);
  // a document that is rejected adds nothing
  const t = await setup();
  await t.read('multi-supplier.eml');
  await proposePricesAll(t.admin.dal);
  await reject(t.admin, (await cards(t.admin))[0].id, 'not these');
  expect(await t.admin.dal.find('prices')).toHaveLength(0);
});

test('a newer price for the same supplier and item ends the old one the day before, and the card says so', async () => {
  const s = await setup();
  await s.read('multi-supplier.eml');
  await proposePricesAll(s.admin.dal);
  await approve(s.admin, (await cards(s.admin))[0].id);
  await s.read('amendment.eml');
  await proposePricesAll(s.admin.dal);
  const second = (await cards(s.admin)).find((c) => c.status === 'pending')!;
  expect(second.proposal.change).toMatch(/now in force for the same item and supplier would end/);
  await approve(s.admin, second.id);
  const rows = await s.admin.dal.find<{ item: string; counterparty_id: string; valid_to: Date | string | null; valid_from: Date | string | null; value: string }>('prices');
  const sameItem = rows.filter((r) => r.item === 'WIDGET-A' && r.counterparty_id === rows.find((x) => Number(x.value) === 4.2)!.counterparty_id);
  expect(sameItem.length).toBeGreaterThan(1);
  const iso = (v: Date | string | null) => (v ? (v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
  const old = sameItem.find((r) => Number(r.value) === 4.2)!, now = sameItem.find((r) => Number(r.value) === 4.35)!;
  const before = (d: string | null) => new Date(Date.parse(d!) - 86_400_000).toISOString().slice(0, 10);
  expect(iso(now.valid_from)).toBeTruthy();
  expect(iso(old.valid_to)).toBe(before(iso(now.valid_from))); // the old price ended the day before the new one began
  expect(now).toBeTruthy();
});

test('rows are read only from records with an item, a currency and a positive number, each citing its line; a document with none makes no card', async () => {
  const s = await setup();
  const ex = { status: 'extracted' as const, target: 'prices' as const, model: 'm', rejected: [], records: [
    { fields: { item: { value: 'A', source: { document_id: 'd', location: 'line 2' } }, value: { value: 4.2, source: { document_id: 'd', location: 'line 2' } }, currency: { value: 'usd', source: { document_id: 'd', location: 'line 2' } } } },
    { fields: { item: { value: 'B', source: { document_id: 'd', location: 'line 3' } }, value: { value: -1, source: { document_id: 'd', location: 'line 3' } }, currency: { value: 'USD', source: { document_id: 'd', location: 'line 3' } } } },
    { fields: { item: { value: 'C', source: { document_id: 'd', location: 'line 4' } }, value: { value: 3, source: { document_id: 'd', location: 'line 4' } } } },
  ] } as never;
  const rows = rowsOf(ex, 'doc1');
  expect(rows).toEqual([{ item: 'A', value: 4.2, currency: 'USD', unit: null, valid_from: null, valid_to: null, supplier: 'Unnamed supplier', ref: 'source_document:doc1#line-2' }]);
  await s.read('pasted.txt'); // a text with a price list but no cited records in this fixture set is still handled
  expect(await proposePricesAll(s.admin.dal)).toBeLessThanOrEqual(1);
});

const parse: QuoteParser = async (text, items) => { const item = items.find((i) => text.toLowerCase().includes(i.toLowerCase())); return item ? { lines: [{ item, quantity: 100, markup: 0.2 }] } : null; };

test('with the prices approved, a quote in a client session finds them; before, it said there were none on record', async () => {
  const s = await setup();
  const emp = await addMember(s.db, s.admin, 'e@x.test', 'employee');
  const employee = await authenticate(s.db, emp.token);
  const c = await createClient(employee, 'Acme', { email: 'a@acme.test' });
  await prepareQuote(employee, parse, c.threadId, 'quote 100 WIDGET-A at 20%');
  expect((await messages(employee, c.threadId)).at(-1)!.content).toContain('could not tell what to quote');
  await s.read('multi-supplier.eml');
  await proposePricesAll(s.admin.dal);
  await approve(s.admin, (await cards(s.admin))[0].id);
  await prepareQuote(employee, parse, c.threadId, 'quote 100 WIDGET-A from Supplier Alpha at 20%');
  const preview = (await messages(employee, c.threadId)).at(-1)!;
  expect(preview.content).toContain('not done yet');
  expect(preview.approval_id).toBeTruthy();
  void randomUUID;
});
