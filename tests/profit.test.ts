import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { appendAudit } from '../audit/audit.ts';
import { createClient } from '../chat/clients.ts';
import { ownerHtml, ownerView } from '../web/owner.ts';
import { appDb, org } from './helpers.ts';

// This month's numbers on the owner view come only from records: approved quotes, supplier orders really placed, typed costs.
async function world() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const sup = randomUUID(), price = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: price, counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  const { clientId } = await createClient(admin, 'Acme');
  const approvedQuote = async (items: object[]) => {
    const id = randomUUID();
    await admin.dal.insert('quotes', { id, client_id: clientId, items, margin: 0.2 });
    await admin.dal.update('quotes', { status: 'approved' }, { id });
    await appendAudit(admin.dal, { actor: admin.profileId, action: 'quote.approved', entity: `quote:${id}`, after: { status: 'approved' } });
    return id;
  };
  return { admin, sup, price, clientId, approvedQuote };
}
const line = (price: string | null, o: object = {}) => ({ item: 'item-one', price_id: price, cost: 10, sell: 12, quantity: 100, currency: 'USD', unit: 'kg', ...o });

test('nothing approved this month: it says so and shows no number', async () => {
  const { admin } = await world();
  const v = (await ownerView(admin))!;
  expect(v.profit.approved).toBeNull();
  expect(ownerHtml({ lang: 'en', path: '/' }, v)).toContain('No quote has been approved this month yet');
});

test('approved quotes are totalled; margin is shown only where orders were really placed, as what was charged against what the orders cost', async () => {
  const { admin, sup, price, clientId, approvedQuote } = await world();
  const q1 = await approvedQuote([line(price)]); // charged 1200
  await approvedQuote([line(price)]); // charged 1200, no order yet
  await admin.dal.insert('supplier_orders', { id: randomUUID(), client_id: clientId, quote_id: q1, supplier_id: sup, items: [], total: 1000, currency: 'USD', status: 'approved' });
  const v = (await ownerView(admin))!;
  expect(v.profit.approved).toMatchObject({ n: 2, revenue: 2400, currency: 'USD' });
  expect(v.profit.ordered).toMatchObject({ n: 1, revenue: 1200, cost: 1000, currency: 'USD' });
  expect(v.profit.ordered!.margin).toBeCloseTo(0.2, 5);
  const html = ownerHtml({ lang: 'en', path: '/' }, v);
  expect(html).toContain('2 approved, worth 2,400 USD.');
  expect(html).toContain('you charged 1,200 USD and the orders cost 1,000 USD, a margin of 20.0% over cost');
});

test('a proposed or cancelled order is not a cost; no order means the cost is said to be unknown', async () => {
  const { admin, sup, price, clientId, approvedQuote } = await world();
  const q = await approvedQuote([line(price)]);
  await admin.dal.insert('supplier_orders', { id: randomUUID(), client_id: clientId, quote_id: q, supplier_id: sup, items: [], total: 900, currency: 'USD', status: 'proposed' });
  const v = (await ownerView(admin))!;
  expect(v.profit.ordered).toBeNull();
  expect(ownerHtml({ lang: 'en', path: '/' }, v)).toContain('what they cost is not known');
});

test('one-off lines with no typed cost are counted as unknown, never guessed; currencies are never added together', async () => {
  const { admin, approvedQuote } = await world();
  await approvedQuote([line(null, { adhoc: true, cost: null, item: 'survey' })]);
  await approvedQuote([line(null, { currency: 'SGD', adhoc: true, cost: 5 })]);
  const v = (await ownerView(admin))!;
  expect(v.profit.adhocNoCost).toBe(1);
  expect(v.profit.mixed).toBe(true);
  const html = ownerHtml({ lang: 'en', path: '/' }, v);
  expect(html).toContain('1 one-off line(s) have no cost typed');
  expect(html).toContain('not added together');
  for (const lang of ['ms', 'zh'] as const) expect(ownerHtml({ lang, path: '/' }, v)).not.toContain('TODO-TRANSLATE');
});
