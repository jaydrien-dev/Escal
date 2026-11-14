import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import { messages, send, type ChatDeps } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { doIt, type ParsedLine, type QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// One-off lines (founder, 13 Nov 2026): a lot of work is ad hoc, so something with no price on record can be quoted by telling the helper its price.
async function setup(withPrices = true) {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  if (withPrices) for (const n of ['Supplier Gamma', 'Supplier Delta']) {
    const sup = randomUUID();
    await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: n, terms: {} });
    await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: n === 'Supplier Gamma' ? 10 : 12, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  }
  const c = await createClient(employee, 'Acme');
  return { admin, employee, ...c };
}
// Reads: item-one (5 of it, a percentage if given), and a one-off written as custom "what it is", a price "at 3200 USD" and a cost "cost 2500".
const parser: QuoteParser = async (text, items) => {
  const lines: ParsedLine[] = [];
  const known = items.find((i) => text.includes(i));
  const pct = [...text.matchAll(/(\d+)% over/g)].at(-1);
  if (known) lines.push({ item: known, quantity: 5, ...(pct ? { markup: Number(pct[1]) / 100 } : {}) });
  const desc = text.match(/custom "([^"]+)"/);
  if (desc) {
    const price = [...text.matchAll(/at (\d+)(?: ([A-Z]{3}))?(?!%)/g)].at(-1), cost = text.match(/cost (\d+)/);
    lines.push({ item: desc[1], custom: true, quantity: 1, ...(price ? { sell: Number(price[1]), currency: price[2] } : {}), ...(cost ? { cost: Number(cost[1]) } : {}) });
  }
  return { lines };
};
const label = (r: string) => (/^(from|at |I will|Ask)/.test(r) ? 'other' : 'quote');
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(s) { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: label(String((s as { request?: string }).request ?? '')), confidence: 0.95 } } }; } } });
const deps = { jev, quoter: parser, drafter: undefined as never, writer: undefined as never } as ChatDeps;
const last = async (u: Parameters<typeof messages>[0], t: string) => (await messages(u, t)).at(-1)!;

test('with NO price list at all, a one-off is quoted from the price and cost the person gives: marked, margin worked out, filed, and needing Do it like any quote', async () => {
  const { admin, employee, threadId } = await setup(false);
  await send(employee, deps, 'quote custom "delivery to the north office, 3 boxes" at 120 USD, cost 90', threadId);
  const m = await last(employee, threadId);
  expect(m.content).toContain('1 × delivery to the north office, 3 boxes at 120 USD (one-off, not from the price book)');
  expect(m.content).toContain('Margin 33.3% over cost');
  expect(m.content).toContain('one-off line typed by a person');
  expect(m.content).toMatch(/quote QUO-\d{4}-0001/);
  expect(m.approval_id).toBeTruthy();
  const [q] = await admin.dal.find<{ status: string; items: { adhoc: boolean; price_id: string | null; cost: number; adhoc_source: string; adhoc_by: string }[] }>('quotes');
  expect(q.status).toBe('draft'); // nothing is approved by saying it
  expect(q.items[0]).toMatchObject({ adhoc: true, price_id: null, cost: 90, adhoc_by: employee.profileId });
  expect(q.items[0].adhoc_source).toMatch(/^chat_thread:/); // every value has its source
  await doIt(employee, threadId, m.approval_id!);
  const done = (await last(employee, threadId)).content;
  expect(done).toContain('The quote is approved');
  expect(done).not.toContain('one-off'); // what goes to the client has no internal note
});

test('no price given: it asks for the price and offers taps; the answer, typed or tapped, completes the quote', async () => {
  const { employee, threadId } = await setup(false);
  await send(employee, deps, 'quote custom "repair visit"', threadId);
  const ask = await last(employee, threadId);
  expect(ask.content).toContain('I need your price for it');
  expect(ask.content).toContain('Ask the suppliers for a price on repair visit');
  expect(ask.label).toBe('question');
  expect(ask.approval_id).toBeNull();
  await send(employee, deps, 'at 80 USD', threadId);
  const now = await last(employee, threadId);
  expect(now.content).toContain('1 × repair visit at 80 USD (one-off');
  expect(now.content).toContain('Margin unknown over cost'); // no cost given: never guessed
  expect(now.content).toContain('has no cost, so the margin was not worked out');
});

test('the currency is asked when it cannot be known, and taken from the other lines or the only currency on record', async () => {
  const none = await setup(false);
  await send(none.employee, deps, 'quote custom "set-up fee" at 50', none.threadId);
  expect((await last(none.employee, none.threadId)).content).toContain('In which currency is the price for "set-up fee"?');
  const some = await setup(true); // the price list is all in USD
  await send(some.employee, deps, 'quote item-one from Supplier Gamma at 20% over cost and custom "set-up fee" at 50', some.threadId);
  const m = await last(some.employee, some.threadId);
  expect(m.content).toContain('5 × item-one at 12 USD per kg'); // 10 + 20%
  expect(m.content).toContain('1 × set-up fee at 50 USD (one-off');
  expect(m.approval_id).toBeTruthy();
});

test('a one-off below the margin threshold is warned about like any other, and is still not blocked', async () => {
  const { admin, employee, threadId } = await setup(false);
  await setMarginThreshold(admin, 0.5);
  await send(employee, deps, 'quote custom "survey" at 110 USD, cost 100', threadId);
  const m = await last(employee, threadId);
  expect(m.content).toContain('BELOW your margin threshold');
  expect(m.approval_id).toBeTruthy();
});

test('two prices for an item: the question comes with one tap per supplier, and the tap finishes the quote', async () => {
  const { employee, threadId } = await setup(true);
  await send(employee, deps, 'quote item-one at 20% over cost', threadId);
  const ask = await last(employee, threadId);
  expect(ask.content).toContain('```choices');
  expect(ask.content).toContain('- from Supplier Gamma');
  expect(ask.content).toContain('- from Supplier Delta');
  await send(employee, deps, 'from Supplier Delta', threadId); // what pressing the button sends
  const done = await last(employee, threadId);
  expect(done.content).toContain('5 × item-one at 14.4 USD per kg'); // 12 + 20%
  expect(done.approval_id).toBeTruthy();
});

test('no markup: the taps are real values only, the business minimum and the last quote, never a made-up number', async () => {
  const { admin, employee, threadId } = await setup(true);
  await send(employee, deps, 'quote item-one from Supplier Gamma', threadId);
  expect((await last(employee, threadId)).content).not.toContain('```choices'); // nothing real to offer yet
  await setMarginThreshold(admin, 0.15);
  await send(employee, deps, 'quote item-one from Supplier Gamma', threadId);
  expect((await last(employee, threadId)).content).not.toContain('```choices'); // one real option is not a choice
  await send(employee, deps, 'quote item-one from Supplier Gamma at 20% over cost', threadId); // a quote now exists
  await send(employee, deps, 'quote item-one from Supplier Gamma', threadId);
  const ask = (await last(employee, threadId)).content;
  expect(ask).toContain('- At 15% over cost (your minimum)');
  expect(ask).toContain('- At 20% over cost (same as their last quote)');
});

test('no price on record: tap Ask the suppliers, the request is drafted; when a supplier price for it is approved into the book the client chat is told once, with taps to quote it', async () => {
  const { admin, employee, threadId } = await setup(false);
  await admin.dal.insert('counterparties', { id: randomUUID(), type: 'supplier', name: 'Supplier Gamma', email: 'gamma@x.test', terms: {} });
  await setMarginThreshold(admin, 0.15);
  const jevRfq: Jev = allowPrivacy({ threshold: 0.7, client: { async call(s) { const r = String((s as { request?: string }).request ?? ''); return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: /^Ask the suppliers/.test(r) ? 'rfq' : label(r), confidence: 0.95 } } }; } } });
  const d = { ...deps, jev: jevRfq, rfqReader: async () => ({ item: 'repair visit', quantity: 2 }) } as ChatDeps;
  await send(employee, d, 'quote custom "repair visit"', threadId);
  await send(employee, d, 'Ask the suppliers for a price on repair visit', threadId); // what pressing the first button sends
  const rfq = await last(employee, threadId);
  expect(rfq.content).toContain('request for a price on repair visit');
  await doIt(employee, threadId, rfq.approval_id!);
  const { applyPriceBook } = await import('../extraction/priceproposal.ts');
  const card = { id: randomUUID(), payload: { rows: [{ item: 'repair visit', value: 70, currency: 'USD', unit: null, valid_from: null, valid_to: null, supplier: 'Supplier Gamma', ref: 'source_document:d#1' }] }, proposal: { source: { ref: 'source_document:d' } } };
  await applyPriceBook(admin, card as never); // the supplier's price card was approved
  const told = await last(employee, threadId);
  expect(told.content).toContain('A price for repair visit has come in: Supplier Gamma charges 70 USD');
  expect(told.content).toContain('To quote it, say how many and the markup'); // one real option is not a choice, so no buttons
  const count = (await messages(employee, threadId)).length;
  await applyPriceBook(admin, { ...card, id: randomUUID() } as never); // the same price again: nobody is told twice
  expect((await messages(employee, threadId)).length).toBe(count);
  await send(employee, d, 'quote 2 of repair visit at 15% over cost', threadId);
  expect((await last(employee, threadId)).content).toContain('× repair visit at 80.5 USD'); // 70 + 15%, now from the price book (the test parser always reads 5)
});

test('a one-off with no price offers what was really charged before for something like it, as one-tap choices: real prices only, never a cost, and nothing when there is no history', async () => {
  const s = await setup();
  const lastText = async (threadId: string) => (await messages(s.employee, threadId)).at(-1)!.content;
  await send(s.employee, deps, 'quote custom "site visit" at 120 USD cost 80', s.threadId);
  await doIt(s.employee, s.threadId, (await messages(s.employee, s.threadId)).at(-1)!.approval_id!);
  const other = await createClient(s.employee, 'Beta');
  await send(s.employee, deps, 'quote custom "site visit"', other.threadId);
  const said = await lastText(other.threadId);
  expect(said).toContain('Earlier quotes for something like it: 120 USD for Acme');
  expect(said).toContain('- 1 of site visit at 120 USD'); // a tap sends this as the next message
  expect(said).not.toMatch(/b80b/); // what it cost is never offered
  await send(s.employee, deps, 'quote custom "rare thing"', other.threadId);
  expect(await lastText(other.threadId)).not.toContain('Earlier quotes');
});
