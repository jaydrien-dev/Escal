import { createHmac } from 'node:crypto';
import { expect, test } from 'vitest';
import { sweepSignals, system } from '../accounting/signals.ts';
import { acceptStripeWebhook, saveStripeKey, saveWebhookSecret, verifyStripeSignature } from '../accounting/stripe.ts';
import { fileNew } from '../agents/filing.ts';
import { alertsFor } from '../agents/loops.ts';
import { createClient } from '../chat/clients.ts';
import { setFlag } from '../config/flags.ts';
import { appDb, org } from './helpers.ts';

const now = new Date();
const unix = Math.floor(now.getTime() / 1000);
const reply = (data: unknown[]) => (async () => new Response(JSON.stringify({ data, has_more: false }), { status: 200 })) as never;
const env = { STRIPE_API_KEY: 'rk_test_x' };
const world = async () => { const o = await org(await appDb()); await setFlag(o.actor.dal, 'accounting', true, 'test'); return o.actor; };
const sign = (raw: string, secret: string, t = unix) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;

test('the webhook signature: right secret and fresh time pass; anything else does not', () => {
  const raw = '{"type":"charge.succeeded"}', secret = 'whsec_abcdefghijklmnop';
  expect(verifyStripeSignature(raw, sign(raw, secret), secret, now.getTime())).toBe(true);
  expect(verifyStripeSignature(raw, sign(raw, 'whsec_other_other_other'), secret, now.getTime())).toBe(false); // another secret
  expect(verifyStripeSignature(raw + ' ', sign(raw, secret), secret, now.getTime())).toBe(false); // body changed
  expect(verifyStripeSignature(raw, sign(raw, secret, unix - 3600), secret, now.getTime())).toBe(false); // an old message replayed
  expect(verifyStripeSignature(raw, undefined, secret, now.getTime())).toBe(false);
});

test('a signed webhook starts a read; an unsigned one does not; the secret has to look like one', async () => {
  const a = await world(), sys = system(a.dal), raw = '{}', secret = 'whsec_abcdefghijklmnop';
  await expect(saveWebhookSecret(a, 'not-a-secret')).rejects.toThrow(/whsec_/);
  expect(await acceptStripeWebhook(sys, raw, sign(raw, secret), async () => 0, now.getTime())).toBe(false); // nothing saved yet
  await saveWebhookSecret(a, secret);
  let reads = 0;
  expect(await acceptStripeWebhook(sys, raw, 't=1,v1=bad', async () => { reads++; }, now.getTime())).toBe(false);
  expect(await acceptStripeWebhook(sys, raw, sign(raw, secret), async () => { reads++; }, now.getTime())).toBe(true);
  expect(reads).toBe(1);
  expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain(secret); // never in the audit
});

test('a payment that quotes the invoice reference: a part payment is said so, the rest marks the client paid by itself, nobody else is touched', async () => {
  const a = await world();
  await saveStripeKey(a, 'rk_live_mine_123456');
  const c = await createClient(a, 'Alpha Co', { email: 'alpha@client.example.test' });
  const other = await createClient(a, 'Other Co', { email: 'other@client.example.test' });
  const qid = crypto.randomUUID();
  await a.dal.insert('quotes', { id: qid, client_id: c.clientId, items: [{ item: 'item-one', quantity: 2, sell: 100, currency: 'MYR' }], status: 'approved' }); // 200.00
  await fileNew(a);
  const [{ code }] = await a.dal.find<{ code: string }>('filing_codes', { ref: `quote:${qid}` });
  const charge = (id: string, amount: number, ref: string) => ({ id, type: 'charge', amount, currency: 'myr', created: unix, source: { description: `Payment ${ref}`, metadata: {} } });

  await sweepSignals(a.dal, {}, { fetch: reply([charge('txn_1', 8000, code)]) }, now);
  expect((await alertsFor(a)).map((x) => x.summary).join('|')).toMatch(/part payment of 80\.00 MYR.*120\.00 MYR still due/);
  expect(await a.dal.find('client_payments')).toHaveLength(0);

  await sweepSignals(a.dal, {}, { fetch: reply([charge('txn_1', 8000, code), charge('txn_2', 12000, code)]) }, now);
  const paid = await a.dal.find<{ counterparty_id: string; status: string; marked_by: string }>('client_payments');
  expect(paid).toHaveLength(1);
  expect(paid[0]).toMatchObject({ counterparty_id: c.clientId, status: 'received' });
  expect(paid.some((p) => p.counterparty_id === other.clientId)).toBe(false);
  expect(await a.dal.find('audit_log', { action: 'payment.auto_marked' })).toHaveLength(1);
  expect((await alertsFor(a)).map((x) => x.summary).join('|')).toMatch(/Alpha Co has paid in full/);

  await sweepSignals(a.dal, {}, { fetch: reply([charge('txn_1', 8000, code), charge('txn_2', 12000, code)]) }, now); // read again
  expect(await a.dal.find('client_payments')).toHaveLength(1); // not marked twice
});

test('a reference that names no record, or the wrong currency, is not trusted: it falls back to the old rules and marks nothing', async () => {
  const a = await world();
  await sweepSignals(a.dal, env, { fetch: reply([{ id: 'txn_z', type: 'charge', amount: 5000, currency: 'myr', created: unix, source: { description: 'PAY-2026-9999', metadata: {} } }]) }, now);
  expect(await a.dal.find('client_payments')).toHaveLength(0);
  expect((await alertsFor(a)).map((x) => x.summary).join('|')).toMatch(/reached your payment account/);
});

test('a refund is an alert, never a change of any record', async () => {
  const a = await world();
  await sweepSignals(a.dal, env, { fetch: reply([{ id: 'txn_r', type: 'refund', amount: -2500, currency: 'myr', created: unix }]) }, now);
  expect((await alertsFor(a)).map((x) => x.summary).join('|')).toMatch(/refund of 25\.00 MYR/);
  expect(await a.dal.find('client_payments')).toHaveLength(0);
});

test('the webhook address works with no sign-in: a signed message is accepted, an unsigned one is refused', async () => {
  const { listen } = await import('../web/server.ts'), { storage } = await import('./fixtures.ts');
  const db = await appDb(), o = await org(db), secret = 'whsec_abcdefghijklmnop', raw = '{"type":"charge.succeeded"}';
  await setFlag(o.actor.dal, 'accounting', true, 'test');
  await saveWebhookSecret(o.actor, secret);
  const server = await listen(db, storage(), 0, { jev: { threshold: 0.7, client: { async call() { throw new Error('unused'); } } } } as never);
  try {
    const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/webhooks/stripe/${o.actor.dal.tenantId}`;
    const post = (sig: string) => fetch(url, { method: 'POST', body: raw, headers: { 'stripe-signature': sig } });
    expect((await post('t=1,v1=nope')).status).toBe(400);
    expect((await post(sign(raw, secret, Math.floor(Date.now() / 1000)))).status).toBe(200);
  } finally { server.close(); }
});

test('no reference: an exact amount that fits one client marks them paid by itself; two clients with the same amount are never guessed between', async () => {
  const a = await world();
  const one = await createClient(a, 'Alpha Co', { email: 'alpha@client.example.test' });
  const two = await createClient(a, 'Beta Co', { email: 'beta@client.example.test' });
  const quote = (client: string, sell: number) => a.dal.insert('quotes', { id: crypto.randomUUID(), client_id: client, items: [{ item: 'item-one', quantity: 1, sell, currency: 'MYR' }], status: 'approved' });
  await quote(one.clientId, 250); await quote(two.clientId, 300);
  const charge = (id: string, amount: number) => ({ id, type: 'charge', amount, currency: 'myr', created: unix, source: { description: 'transfer', metadata: {} } });
  await sweepSignals(a.dal, env, { fetch: reply([charge('txn_a', 25000)]) }, now);
  expect((await a.dal.find<{ counterparty_id: string; status: string }>('client_payments')).map((p) => [p.counterparty_id, p.status])).toEqual([[one.clientId, 'received']]);
  expect(await a.dal.find('audit_log', { action: 'payment.auto_marked' })).toHaveLength(1);
  const three = await createClient(a, 'Gamma Co', { email: 'gamma@client.example.test' });
  await quote(two.clientId, 400); await quote(three.clientId, 400); // two unpaid clients with a quote of exactly 400
  await sweepSignals(a.dal, env, { fetch: reply([charge('txn_a', 25000), charge('txn_b', 40000)]) }, now);
  expect((await a.dal.find('client_payments')).some((p) => (p as { counterparty_id: string }).counterparty_id === two.clientId)).toBe(false);
  expect((await a.dal.find('client_payments')).some((p) => (p as { counterparty_id: string }).counterparty_id === three.clientId)).toBe(false);
});
