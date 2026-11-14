import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { approve } from '../approvals/approvals.ts';
import { draftQuote, releaseQuote } from '../agents/sales.ts';
import { setAllPaused } from '../agents/core.ts';
import { messages } from '../chat/chat.ts';
import { sweepChases, usualGapDays } from '../chat/chase.ts';
import { createClient } from '../chat/clients.ts';
import { doIt, prepareQuote, proposeSupplierOrders, type QuoteParser } from '../chat/session.ts';
import { setFlag } from '../config/flags.ts';
import { planItems } from '../web/plan.ts';
import { appDb, org } from './helpers.ts';

// Chasing: a supplier who has not answered an order, and a regular client gone quiet, each get a nudge PREPARED (fixed wording, a card, one button). Nothing sends by itself,
// nothing repeats without a limit, and the nudges show up in Today's plan with the rest.
const DAY = 86_400_000;
const later = (days: number) => new Date(Date.now() + days * DAY);
const parse: QuoteParser = async () => ({ lines: [{ item: 'WIDGET-A', quantity: 100, markup: 0.2 }] });

async function setup() {
  const db = await appDb(); const a = (await org(db)).actor;
  const sup = randomUUID(), price = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: price, counterparty_id: sup, item: 'WIDGET-A', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  return { db, a, sup, price };
}
type S = Awaited<ReturnType<typeof setup>>;
const lastApproval = async (s: S, threadId: string) => [...(await messages(s.a, threadId))].reverse().find((m) => m.approval_id)!.approval_id!;
const lastText = async (s: S, threadId: string) => (await messages(s.a, threadId)).at(-1)!.content;
// an order the way the business makes it: a quote approved `daysAgo` days ago
async function orderAt(s: S, clientId: string, daysAgo: number) {
  const r = await draftQuote(s.a, { clientId, lines: [{ item: 'WIDGET-A', priceId: s.price, quantity: 1, sell: 5 }] });
  if (r.status !== 'drafted') throw new Error('quote not made');
  await approve(s.a, r.approvalId, undefined, new Date(Date.now() - daysAgo * DAY));
  await releaseQuote(s.a, r.quoteId);
}
// an approved supplier order for a client
async function supplierOrder(s: S, name = 'Acme') {
  const c = await createClient(s.a, name, { email: `${name.toLowerCase()}@client.example.test` });
  await prepareQuote(s.a, parse, c.threadId, 'quote 100 WIDGET-A at 20%');
  await doIt(s.a, c.threadId, await lastApproval(s, c.threadId));
  await proposeSupplierOrders(s.a, c.threadId);
  const [o] = (await s.a.dal.find<{ id: string; client_id: string; approval_id: string }>('supplier_orders')).filter((x) => x.client_id === c.clientId);
  await doIt(s.a, c.threadId, o.approval_id);
  return { c, order: o };
}

test('the usual gap is the middle of the gaps between orders, and null with fewer than two', () => {
  expect(usualGapDays([10])).toBeNull();
  expect(usualGapDays([10, 40])).toBe(30);
  expect(usualGapDays([0, 10, 40, 50])).toBe(10);
  expect(usualGapDays([0, 10, 50])).toBe(25);
});

test('a supplier order with no answer gets a reminder prepared after a few business days: fixed wording, in the client chat, never sent by itself, twice at most, and the order is left as it was', async () => {
  const s = await setup();
  const { c, order } = await supplierOrder(s);
  expect(await sweepChases(s.a.dal, later(0))).toBe(0); // just sent
  expect(await sweepChases(s.a.dal, later(10))).toBe(1);
  const card = (await messages(s.a, c.threadId)).at(-1)!;
  expect(card.content).toContain('Supplier Alpha has not answered the order for Acme');
  expect(card.content).toContain('100 × WIDGET-A at 4 USD per unit'); // what the supplier charges us, never what we charge the client
  expect(card.content).toContain('Could you please confirm');
  expect(card.content).not.toMatch(/margin|sell price/i);
  expect(card.approval_id).toBeTruthy();
  expect(await sweepChases(s.a.dal, later(11))).toBe(0); // the first one is still waiting for a person
  await doIt(s.a, c.threadId, card.approval_id!);
  expect(await lastText(s, c.threadId)).toContain('Sending is off, so nothing was sent');
  expect((await s.a.dal.find<{ status: string }>('supplier_orders', { id: order.id }))[0].status).toBe('approved'); // a reminder changes nothing about the order
  expect(await s.a.dal.find('audit_log', { action: 'supplier_order.chase_approved' })).toHaveLength(1);
  expect(await sweepChases(s.a.dal, later(1))).toBe(0); // too soon after the last (the reminder is dated by the clock, so "soon" is counted from today)
  expect(await sweepChases(s.a.dal, later(25))).toBe(1); // the second
  await doIt(s.a, c.threadId, await lastApproval(s, c.threadId));
  expect(await sweepChases(s.a.dal, later(60))).toBe(0); // the cap: two per order
  expect(await s.a.dal.find('audit_log', { action: 'chase.supplier_prepared' })).toHaveLength(2);
});

test('a supplier who has written since the order is not chased, and an order already paid is not', async () => {
  const s = await setup();
  const wrote = await supplierOrder(s, 'Writer'); const paid = await supplierOrder(s, 'Payer');
  await s.a.dal.insert('mail_messages', { id: randomUUID(), connection_id: randomUUID(), provider: 'imap', folder: 'INBOX', uid: 1, message_id: 'm1', document_id: randomUUID(), sender: 'Alpha <sales@alpha.example.test>', thread_key: null, sent_at: later(1).toISOString() });
  await s.a.dal.update('supplier_orders', { status: 'paid' }, { id: paid.order.id });
  // both orders are to the same supplier: it wrote after they were sent, so that is not silence; and the paid order is never chased
  expect(await sweepChases(s.a.dal, later(10))).toBe(0);
  for (const x of [wrote, paid]) expect((await messages(s.a, x.c.threadId)).some((m) => m.content.includes('has not answered the order'))).toBe(false);
  await s.a.dal.update('supplier_orders', { status: 'approved' }, { id: paid.order.id }); // not paid after all, and the mail is from before the next order
  expect(await sweepChases(s.a.dal, later(10))).toBe(0); // still no: the supplier has written since this order too
});

test('a regular client gone quiet gets a friendly check-in; too little history, a Lost client, a client being quoted, and a second ask within two months get nothing', async () => {
  const s = await setup();
  const reg = await createClient(s.a, 'Regular Co', { email: 'r@client.example.test' });
  const few = await createClient(s.a, 'Twice Co', { email: 't@client.example.test' });
  const lost = await createClient(s.a, 'Lost Co', { email: 'l@client.example.test' });
  const busy = await createClient(s.a, 'Busy Co', { email: 'b@client.example.test' });
  for (const d of [90, 60, 30]) { await orderAt(s, reg.clientId, d); await orderAt(s, lost.clientId, d); await orderAt(s, busy.clientId, d); }
  for (const d of [60, 30]) await orderAt(s, few.clientId, d);
  await s.a.dal.update('counterparties', { stage: 'Lost' }, { id: lost.clientId });
  await s.a.dal.insert('quotes', { id: randomUUID(), client_id: busy.clientId, items: [], margin: null });
  expect(await sweepChases(s.a.dal, later(5))).toBe(0); // not quiet for long enough yet
  expect(await sweepChases(s.a.dal, later(30))).toBe(1);
  const card = (await messages(s.a, reg.threadId)).at(-1)!;
  expect(card.content).toContain('has ordered regularly');
  expect(card.content).toContain('It has been a while since your last order with us');
  expect(card.approval_id).toBeTruthy();
  expect(await sweepChases(s.a.dal, later(31))).toBe(0); // the first one still waits
  await doIt(s.a, reg.threadId, card.approval_id!);
  expect(await sweepChases(s.a.dal, later(50))).toBe(0); // within two months of the last ask
  expect(await sweepChases(s.a.dal, later(100))).toBe(1); // later again
  expect((await s.a.dal.find('audit_log', { action: 'chase.checkin_prepared' })).map((e) => (e as { entity: string }).entity)).toEqual([`counterparty:${reg.clientId}`, `counterparty:${reg.clientId}`]);
});

test('chasing stops with the big red button, and the nudges are in Today\'s plan like every other preview', async () => {
  const s = await setup();
  const { c } = await supplierOrder(s);
  await setAllPaused(s.a, true);
  expect(await sweepChases(s.a.dal, later(10))).toBe(0);
  await setAllPaused(s.a, false);
  expect(await sweepChases(s.a.dal, later(10))).toBe(1);
  const pending = await s.a.dal.find<import('../approvals/approvals.ts').ApprovalRow>('approvals', { status: 'pending' });
  const plan = await planItems(s.a, pending);
  expect(plan.some((p) => p.threadId === c.threadId && p.summary.includes('reminder'))).toBe(true);
  void setFlag;
});
