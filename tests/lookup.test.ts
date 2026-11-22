import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { describe as describeQuery, interpret, lookup } from '../memory/lookup.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

// One search for the Memory page and the helpers: it reads what the person may see, picks a display for each kind of thing, and every row carries a reference.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });

async function setup() {
  const db = await appDb(), { actor: a } = await org(db);
  const client = randomUUID(), sup = randomUUID(), other = randomUUID();
  await a.dal.insert('counterparties', { id: client, type: 'client', name: 'Acme Trading', email: 'buyer@acme.example.test', terms: {} });
  await a.dal.insert('counterparties', { id: other, type: 'client', name: 'Zed Supplies', email: null, terms: {} });
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-two', value: 9.5, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-2' });
  await a.dal.insert('quotes', { id: randomUUID(), client_id: client, status: 'approved', items: [{ item: 'item-one', sell: 5, quantity: 100, currency: 'USD', unit: 'unit' }] });
  await a.dal.insert('quotes', { id: randomUUID(), client_id: other, status: 'draft', items: [{ item: 'item-two', sell: 12, quantity: 10, currency: 'USD', unit: 'unit' }] });
  const m = await addItem(a, jev, { type: 'fact', entityKey: 'supplier-alpha', field: 'lead time', value: '14 days', sourceReference: 'source_document:t#1' });
  await approveItem(a, m.inboxId!);
  return { a, client, sup };
}

test('with nothing asked it gives an overview of how much there is of each kind, each a way in', async () => {
  const { a } = await setup();
  const r = await lookup(a, { text: '' });
  expect(r.blocks).toHaveLength(1);
  const b = r.blocks[0];
  expect(b.type).toBe('numbers');
  if (b.type === 'numbers') {
    expect(b.items.find((i) => i.label === 'lookup.n.client')!.value).toBe(2);
    expect(b.items.find((i) => i.label === 'lookup.n.price')!.value).toBe(2);
    expect(b.items.find((i) => i.label === 'lookup.n.quote')!.value).toBe(2);
    expect(b.items.every((i) => i.href.startsWith('/memory?kinds='))).toBe(true);
  }
});

test('each kind of thing gets its own display, and every hit carries a reference to a real record', async () => {
  const { a } = await setup();
  const r = await lookup(a, { text: 'acme' });
  expect(r.blocks.map((b) => b.type)).toEqual(['card', 'table']); // the client as a card, their quote as a table
  const price = await lookup(a, { text: 'item-one' });
  const table = price.blocks.find((b) => b.type === 'table' && b.title === 'lookup.prices');
  expect(table && table.type === 'table' && table.rows[0]).toContain('item-one');
  const fact = await lookup(a, { text: 'lead time' });
  expect(fact.blocks[0]).toMatchObject({ type: 'list', title: 'lookup.facts' });
  for (const h of [...r.hits, ...price.hits, ...fact.hits]) expect(h.ref).toMatch(/^(counterparty|price|quote|memory_item):[0-9a-f-]{36}$/);
});

test('filters narrow it: by kind, by client, by item, and by date', async () => {
  const { a } = await setup();
  expect((await lookup(a, { text: '', kinds: ['price'] })).blocks.map((b) => b.type)).toEqual(['table']);
  const zed = await lookup(a, { text: '', kinds: ['quote'], client: 'zed' });
  expect(zed.hits).toHaveLength(1);
  expect(zed.hits[0].text).toContain('item-two');
  expect((await lookup(a, { text: '', kinds: ['quote'], item: 'item-one' })).hits).toHaveLength(1);
  expect((await lookup(a, { text: '', kinds: ['quote'], from: '2999-01-01' })).empty).toBe(true); // nothing that late
  expect((await lookup(a, { text: 'no such thing at all' })).empty).toBe(true);
});

test('a question in plain words only becomes a filter, shown back to the person; a bad answer gives nothing', async () => {
  const seen: string[] = [];
  const ask = async (p: string) => { seen.push(p); return 'Sure: {"text":"","kinds":["quote","nonsense"],"client":"Acme","item":"item-one","from":"2026-10-01","to":"2026-10-31"}'; };
  const q = await interpret(ask, 'what did we quote Acme for item-one in October?', new Date('2026-11-16'));
  expect(q).toEqual({ text: '', kinds: ['quote'], client: 'Acme', item: 'item-one', from: '2026-10-01', to: '2026-10-31' }); // an unknown kind is dropped
  expect(seen[0]).toContain('Do not answer the question');
  expect(describeQuery(q!)).toBe('quote · client Acme · item item-one · from 2026-10-01 · to 2026-10-31');
  expect(await interpret(async () => 'I cannot do that', 'x')).toBeNull();
  expect(await interpret(async () => { throw new Error('down'); }, 'x')).toBeNull();
});
