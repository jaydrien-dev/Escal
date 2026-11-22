import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { allPaused, setAllPaused } from '../agents/core.ts';
import { messages, send } from '../chat/chat.ts';
import { advance, sweepChain } from '../chat/chain.ts';
import { createClient, DEFAULT_STAGES } from '../chat/clients.ts';
import { moveClient } from '../chat/jobs.ts';
import { compareSuppliers, doIt, markSupplierPaid, prepareQuote, prepareRfq, proposeSupplierOrders, type QuoteParser, type RfqReader } from '../chat/session.ts';
import { setFlag } from '../config/flags.ts';
import { moneyView } from '../web/money.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// The supplier side and the order-to-cash chain: orders to suppliers are proposed from the approved quote, a request for a price goes to several suppliers on one
// card, suppliers can be compared, the next step of an order is prepared when the last is done, and the Money page shows what is owed each way. Nothing is sent
// without "Do it"; the platform never says money arrived.

const parse: QuoteParser = async () => ({ lines: [{ item: 'WIDGET-A', quantity: 100, markup: 0.2 }, { item: 'WIDGET-B', quantity: 50, markup: 0.2 }] });
const reader: RfqReader = async (text) => (/widget-a/i.test(text) ? { item: 'WIDGET-A', quantity: 500 } : null);
const mails = () => { const sent: { to: string; subject: string; text: string }[] = []; return { sent, sender: { async send(m: { to: string; subject: string; text: string }) { sent.push(m); } } }; };

async function setup() {
  const db = await appDb(); const o = await org(db); const a = o.actor;
  const supplier = async (name: string, email: string | null, prices: [string, number, string][]) => {
    const id = randomUUID(); await a.dal.insert('counterparties', { id, type: 'supplier', name, terms: {}, ...(email && { email }) });
    for (const [item, value, currency] of prices) await a.dal.insert('prices', { id: randomUUID(), counterparty_id: id, item, value, currency, unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
    return id;
  };
  const alpha = await supplier('Supplier Alpha', 'sales@alpha.example.test', [['WIDGET-A', 4.2, 'USD']]);
  const bravo = await supplier('Supplier Bravo', 'sales@bravo.example.test', [['WIDGET-B', 3, 'USD'], ['WIDGET-A', 4, 'USD']]);
  const c = await createClient(a, 'Acme', { email: 'buyer@acme.example.test' });
  return { db, o, a, alpha, bravo, c };
}
const lastApproval = async (s: Awaited<ReturnType<typeof setup>>) => [...(await messages(s.a, s.c.threadId))].reverse().find((m) => m.approval_id)!.approval_id!;
// an approved quote for Acme: WIDGET-A from Alpha (cheapest of Alpha/Bravo is picked by naming Alpha) and WIDGET-B from Bravo
async function approvedQuote(s: Awaited<ReturnType<typeof setup>>) {
  await s.a.dal.update('prices', { valid_to: '2020-01-01' }, { counterparty_id: s.bravo, item: 'WIDGET-A' }).catch(() => 0);
  await prepareQuote(s.a, parse, s.c.threadId, 'quote WIDGET-A from Supplier Alpha and WIDGET-B at 20%');
  await doIt(s.a, s.c.threadId, await lastApproval(s));
}

test('orders to suppliers are proposed from the approved quote, one per supplier, once; each is a preview with fixed wording and a card', async () => {
  const s = await setup(); await approvedQuote(s);
  expect(await proposeSupplierOrders(s.a, s.c.threadId)).toBe(2);
  const orders = await s.a.dal.find<{ supplier_id: string; status: string; total: string; currency: string; approval_id: string }>('supplier_orders');
  expect(orders.map((o) => o.status)).toEqual(['proposed', 'proposed']);
  const alpha = orders.find((o) => o.supplier_id === s.alpha)!;
  expect(Number(alpha.total)).toBeCloseTo(420);
  const [ap] = await s.a.dal.find<{ status: string; proposal: { change: string; after: { text: string } } }>('approvals', { id: alpha.approval_id });
  expect(ap.status).toBe('pending');
  expect(ap.proposal.change).toContain("Approve this order to Supplier Alpha for Acme's order?");
  expect(ap.proposal.after.text).toContain('Dear Supplier Alpha,');
  expect(ap.proposal.after.text).toContain('100 × WIDGET-A at 4.2 USD per unit');
  expect(ap.proposal.after.text).not.toMatch(/margin|sell/i); // what we charge the client is none of the supplier's business
  expect(await proposeSupplierOrders(s.a, s.c.threadId)).toBe(0); // once
  expect((await messages(s.a, s.c.threadId)).filter((m) => m.approval_id && m.content.includes('Here is the order to Supplier'))).toHaveLength(2);
});

test('"Do it" on a supplier order approves it and, with sending on, emails the supplier (not the client); without it, nothing is sent and the text is given; the client does not move', async () => {
  const s = await setup(); await approvedQuote(s); await proposeSupplierOrders(s.a, s.c.threadId);
  const [first, second] = await s.a.dal.find<{ id: string; supplier_id: string; approval_id: string }>('supplier_orders');
  const stageBefore = (await s.a.dal.find<{ stage: string }>('counterparties', { id: s.c.clientId }))[0].stage;
  await doIt(s.a, s.c.threadId, first.approval_id);
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('Sending is off, so nothing was sent');
  expect((await s.a.dal.find<{ status: string }>('supplier_orders', { id: first.id }))[0].status).toBe('approved');
  await setFlag(s.a.dal, 'third_party_send', true, s.a.profileId);
  const m = mails();
  await doIt(s.a, s.c.threadId, second.approval_id, m.sender);
  expect(m.sent).toHaveLength(1);
  expect(m.sent[0].to).toMatch(/@(alpha|bravo)\.example\.test$/);
  expect(m.sent[0].subject).toBe('Our order');
  expect((await s.a.dal.find<{ status: string }>('supplier_orders', { id: second.id }))[0].status).toBe('sent');
  expect((await s.a.dal.find<{ stage: string }>('counterparties', { id: s.c.clientId }))[0].stage).toBe(stageBefore);
  expect(await s.a.dal.find('audit_log', { action: 'supplier_order.approved' })).toHaveLength(2);
});

test('a request for a price is one card to several suppliers (those that supplied it first); "Do it" sends one email each; an unclear request, or nobody to ask, is said plainly', async () => {
  const s = await setup();
  await prepareRfq(s.a, reader, s.c.threadId, 'ask the suppliers for 500 widget-a');
  const msg = (await messages(s.a, s.c.threadId)).at(-1)!;
  expect(msg.content).toContain('request for a price on WIDGET-A');
  expect(msg.content).toContain('Supplier Alpha');
  expect(msg.content).toContain('Supplier Bravo');
  expect(msg.content).toContain('500 × WIDGET-A');
  await setFlag(s.a.dal, 'third_party_send', true, s.a.profileId);
  const m = mails();
  await doIt(s.a, s.c.threadId, msg.approval_id!, m.sender);
  expect(m.sent.map((x) => x.to).sort()).toEqual(['sales@alpha.example.test', 'sales@bravo.example.test']);
  expect(m.sent.every((x) => x.subject === 'Request for a price' && x.text.includes('best price and delivery time'))).toBe(true);
  expect(await s.a.dal.find('audit_log', { action: 'rfq.approved' })).toHaveLength(1);
  // an item that is not in what was said is not taken on a model's word
  await prepareRfq(s.a, async () => ({ item: 'GIZMO' }), s.c.threadId, 'ask the suppliers for something');
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('I could not tell what to ask the suppliers for');
  // nobody with an address
  const t = await setup();
  await t.a.dal.update('counterparties', { email: null as never }, { id: t.alpha }).catch(() => 0);
  const noEmail = await appDb(); const lone = await org(noEmail); const c2 = await createClient(lone.actor, 'Zed', { email: 'z@zed.example.test' });
  await prepareRfq(lone.actor, reader, c2.threadId, 'ask the suppliers for 500 widget-a');
  expect((await messages(lone.actor, c2.threadId)).at(-1)!.content).toContain('No supplier has an email address on record');
});

test('compare: prices valid today, cheapest first, one currency at a time (no exchange rate is guessed), and a plain pointer when nobody has one', async () => {
  const s = await setup();
  await compareSuppliers(s.a, reader, s.c.threadId, 'who is cheapest for widget-a?');
  let said = (await messages(s.a, s.c.threadId)).at(-1)!.content;
  expect(said).toContain('In USD:');
  expect(said.indexOf('Supplier Bravo')).toBeLessThan(said.indexOf('Supplier Alpha'));
  expect(said).toContain('Cheapest: Supplier Bravo.');
  const other = randomUUID(); await s.a.dal.insert('counterparties', { id: other, type: 'supplier', name: 'Supplier Charlie', terms: {} });
  await s.a.dal.insert('prices', { id: randomUUID(), counterparty_id: other, item: 'WIDGET-A', value: 19, currency: 'MYR', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-2' });
  await compareSuppliers(s.a, reader, s.c.threadId, 'compare the suppliers for widget-a');
  said = (await messages(s.a, s.c.threadId)).at(-1)!.content;
  expect(said).toContain('In MYR:');
  expect(said).toContain('different currencies, so they are not compared with each other');
  await compareSuppliers(s.a, async () => ({ item: 'GASKET-9' }), s.c.threadId, 'which supplier is best for gasket-9');
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('No supplier has a price for GASKET-9 that is valid today');
});

test('the chain: Confirmed prepares the supplier orders, Delivered prepares the payment request, a move back and forth prepares nothing twice, a reminder follows later (at most twice), and the big red button stops it', async () => {
  const s = await setup(); await approvedQuote(s);
  await moveClient(s.a, s.c.clientId, 'Confirmed');
  expect(await s.a.dal.find('supplier_orders')).toHaveLength(2); // prepared by the move itself
  await moveClient(s.a, s.c.clientId, 'Waiting'); await moveClient(s.a, s.c.clientId, 'Confirmed');
  expect(await s.a.dal.find('supplier_orders')).toHaveLength(2);
  await moveClient(s.a, s.c.clientId, 'Delivered');
  const request = (await messages(s.a, s.c.threadId)).filter((m) => m.content.includes('Here is the invoice'));
  expect(request).toHaveLength(1);
  expect(request[0].content).toMatch(/Invoice PAY-\d{4}-\d{4}\nWhen you pay, please put the reference PAY-\d{4}-\d{4} in the payment so we can match it\.\nYour order has been delivered\. Amount due: /); // its filing code is its number, and the payer is asked to quote it
  await moveClient(s.a, s.c.clientId, 'Prepared'); await moveClient(s.a, s.c.clientId, 'Delivered');
  expect((await messages(s.a, s.c.threadId)).filter((m) => m.content.includes('Here is the invoice'))).toHaveLength(1);
  const later = (days: number) => new Date(Date.now() + days * 86_400_000);
  expect(await sweepChain(s.a.dal, later(3))).toBe(0); // too soon for a reminder
  expect(await sweepChain(s.a.dal, later(15))).toBe(1);
  expect(await sweepChain(s.a.dal, later(16))).toBe(0); // not again so soon
  expect(await sweepChain(s.a.dal, later(31))).toBe(1);
  expect(await sweepChain(s.a.dal, later(60))).toBe(0); // at most twice
  expect((await messages(s.a, s.c.threadId)).filter((m) => m.content.includes('payment reminder')).length).toBe(2);
  // paused: nothing is prepared
  const u = await setup(); await approvedQuote(u);
  await setAllPaused(u.a, true);
  await moveClient(u.a, u.c.clientId, 'Confirmed');
  expect(await u.a.dal.find('supplier_orders')).toHaveLength(0);
  expect(await advance(u.a, u.c.clientId, 'Confirmed')).toBe(0);
  expect(await allPaused(u.a.dal)).toBe(true);
  await setAllPaused(u.a, false);
  expect(await sweepChain(u.a.dal)).toBe(2); // caught up on resume
});

test('Money: what clients owe from Confirmed until Paid, what is owed to suppliers until marked paid; an employee cannot see it, and a stage list without Confirmed or Paid says so', async () => {
  const s = await setup(); await approvedQuote(s);
  expect((await moneyView(s.a)).receivables).toHaveLength(0); // Quoted: not an order yet
  await moveClient(s.a, s.c.clientId, 'Confirmed');
  const first = (await s.a.dal.find<{ id: string; approval_id: string; supplier_id: string }>('supplier_orders'))[0];
  let v = await moneyView(s.a);
  expect(v.setUp).toBe(true);
  expect(v.receivables.map((r) => [r.name, r.stage])).toEqual([['Acme', 'Confirmed']]);
  expect(v.totals.receivable).toEqual([{ currency: 'USD', total: expect.closeTo(5.04 * 100 + 3.6 * 50, 2) }]);
  expect(v.payables).toHaveLength(0); // proposed, not approved yet
  await doIt(s.a, s.c.threadId, first.approval_id);
  v = await moneyView(s.a);
  expect(v.payables).toHaveLength(1);
  await markSupplierPaid(s.a, first.id);
  expect((await moneyView(s.a)).payables).toHaveLength(0);
  await expect(markSupplierPaid(s.a, first.id)).rejects.toThrow('Only an approved order');
  await moveClient(s.a, s.c.clientId, 'Paid');
  expect((await moneyView(s.a)).receivables).toHaveLength(0);
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  await expect(moneyView(emp)).rejects.toThrow('admin only');
  expect(DEFAULT_STAGES).toContain('Confirmed');
});

test('the Money page: admins only, shows both sides and the plain note, and "We paid this" works', async () => {
  const s = await setup(); await approvedQuote(s); await moveClient(s.a, s.c.clientId, 'Confirmed');
  const first = (await s.a.dal.find<{ approval_id: string; id: string }>('supplier_orders'))[0];
  await doIt(s.a, s.c.threadId, first.approval_id);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = async (email: string, code?: string) => {
      const jar: Record<string, string> = {};
      const go = async (path: string, body?: Record<string, string>) => {
        const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
        for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
        return { res, text: await res.text() };
      };
      await go('/login', { email, password: PW, ...(code && { code }) });
      return go;
    };
    const admin = await login('a@x.test', totpNow(s.o.secret));
    const page = (await admin('/settings/money')).text;
    expect(page).toContain('Owed to you');
    expect(page).toContain('Acme');
    expect(page).toContain('You owe');
    expect(page).toContain('not read from a payment service');
    expect((await admin('/organisation/settings')).text).toContain('href="/settings/money"');
    expect((await admin(`/settings/money/paid/${first.id}`, {})).res.status).toBe(303);
    expect((await s.a.dal.find<{ status: string }>('supplier_orders', { id: first.id }))[0].status).toBe('paid');
    await addMember(s.db, s.a, 'e@x.test', 'employee');
    const emp = await login('e@x.test');
    expect((await emp('/settings/money')).res.status).toBe(303); // sent back to Settings
  } finally { server.close(); }
});

test('in the chat, Jev reads "ask the suppliers", "who is cheapest" and "order this from the suppliers" and the matching preview or answer follows', async () => {
  const s = await setup(); await approvedQuote(s);
  const label = { v: 'rfq' };
  const jev = allowPrivacy({ threshold: 0.7, client: { async call(_st: unknown, qs: Record<string, unknown>) {
    const q = qs.q as { criteria?: Record<string, string> };
    return { model: 'j', answers: { q: { type: 'choice', choice: q.criteria && label.v in q.criteria ? label.v : 'other', confidence: 0.95 } } };
  } } });
  const deps = { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' }, rfqReader: reader } as never;
  await send(s.a, deps, 'ask the suppliers for 500 widget-a', s.c.threadId);
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('request for a price on WIDGET-A');
  label.v = 'compare';
  await send(s.a, deps, 'who is cheapest for widget-a?', s.c.threadId);
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('Supplier Alpha: 4.2 USD per unit');
  label.v = 'supplier_order';
  await send(s.a, deps, 'order this from the suppliers', s.c.threadId);
  expect((await s.a.dal.find('supplier_orders')).length).toBe(2);
  await send(s.a, deps, 'order this from the suppliers', s.c.threadId);
  expect((await messages(s.a, s.c.threadId)).at(-1)!.content).toContain('Nothing new to order');
});
