import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { approve } from '../approvals/approvals.ts';
import { setAllPaused } from '../agents/core.ts';
import { draftQuote, releaseQuote } from '../agents/sales.ts';
import { registerLoop, runLoops, type AlertRow } from '../agents/loops.ts';
import { STANDING } from '../agents/standing.ts';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { activeRepeat, setRepeat, stopRepeat, sweepRepeats } from '../chat/repeat.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// Do it again: a rule a person sets, or a regular client's own pattern, makes the same order as last time as a PREVIEW. Never final, never sent, and it stops when it should.
const DAY = 86_400_000;
const later = (days: number) => new Date(Date.now() + days * DAY);

async function setup() {
  const db = await appDb(); const o = await org(db); const a = o.actor;
  const sup = randomUUID(), price = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
  await a.dal.insert('prices', { id: price, counterparty_id: sup, item: 'WIDGET-A', value: 10, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  return { db, o, a, price };
}
type S = Awaited<ReturnType<typeof setup>>;
async function orderAt(s: S, clientId: string, daysAgo: number) {
  const r = await draftQuote(s.a, { clientId, lines: [{ item: 'WIDGET-A', priceId: s.price, quantity: 5, sell: 12 }] });
  if (r.status !== 'drafted') throw new Error('quote not made');
  await approve(s.a, r.approvalId, undefined, new Date(Date.now() - daysAgo * DAY));
  await releaseQuote(s.a, r.quoteId);
}
const last = async (s: S, threadId: string) => (await messages(s.a, threadId)).at(-1)!;

test('a rule needs an earlier quote; once set it prepares the same order as a preview on its day, only then, and does not pile up', async () => {
  const s = await setup();
  const c = await createClient(s.a, 'Acme', { email: 'a@client.example.test' });
  await expect(setRepeat(s.a, c.threadId, 'month')).rejects.toThrow(/no earlier quote/);
  await expect(setRepeat(s.a, c.threadId, 'daily')).rejects.toThrow(/Choose every week/);
  await orderAt(s, c.clientId, 3);
  await setRepeat(s.a, c.threadId, 'month');
  expect((await last(s, c.threadId)).content).toContain('Nothing happens until you press "Do it"');
  expect(await activeRepeat(s.a.dal, c.clientId)).toMatchObject({ every_days: 30, month_day: new Date().getUTCDate(), status: 'active' });
  expect(await sweepRepeats(s.a.dal, later(10))).toBe(0); // not due
  expect(await sweepRepeats(s.a.dal, later(31))).toBe(1);
  const card = await last(s, c.threadId);
  expect(card.approval_id).toBeTruthy();
  expect(card.content).toContain('5 × WIDGET-A at 12 USD'); // the same order, through the ordinary price rules
  expect(await sweepRepeats(s.a.dal, later(32))).toBe(0); // the next one is a month on, and this one still waits
  expect(await sweepRepeats(s.a.dal, later(62))).toBe(0); // a quote for them is already being made: nothing piles up
  expect((await s.a.dal.find('audit_log', { action: 'repeat.prepared' })).length).toBeGreaterThanOrEqual(1);
  await setRepeat(s.a, c.threadId, 'week'); // a new rule replaces the old one
  expect(await s.a.dal.find('repeat_rules', { client_id: c.clientId, status: 'active' })).toHaveLength(1);
  await stopRepeat(s.a, c.threadId);
  expect(await activeRepeat(s.a.dal, c.clientId)).toBeNull();
});

test('a rule stops by itself when the client is Lost, and the big red button stops everything', async () => {
  const s = await setup();
  const gone = await createClient(s.a, 'Gone Co', { email: 'g@client.example.test' });
  const live = await createClient(s.a, 'Live Co', { email: 'l@client.example.test' });
  for (const c of [gone, live]) { await orderAt(s, c.clientId, 3); await setRepeat(s.a, c.threadId, 'week'); }
  await s.a.dal.update('counterparties', { stage: 'Lost' }, { id: gone.clientId });
  await setAllPaused(s.a, true);
  expect(await sweepRepeats(s.a.dal, later(10))).toBe(0);
  expect(await activeRepeat(s.a.dal, gone.clientId)).not.toBeNull(); // paused: not even tidied
  await setAllPaused(s.a, false);
  expect(await sweepRepeats(s.a.dal, later(10))).toBe(1);
  expect(await activeRepeat(s.a.dal, gone.clientId)).toBeNull();
  expect((await last(s, live.threadId)).approval_id).toBeTruthy();
});

test('a regular client who is due by their own pattern gets the preview prepared (once per order), the "usually reorders" alert is closed, and one with a rule, too little history or a quote already being made is left alone', async () => {
  const s = await setup();
  const offs = STANDING.map(registerLoop);
  try {
    const reg = await createClient(s.a, 'Regular Co', { email: 'r@client.example.test' });
    const few = await createClient(s.a, 'Twice Co', { email: 't@client.example.test' });
    const ruled = await createClient(s.a, 'Ruled Co', { email: 'u@client.example.test' });
    for (const d of [70, 40, 10]) { await orderAt(s, reg.clientId, d); await orderAt(s, ruled.clientId, d); }
    for (const d of [70, 10]) await orderAt(s, few.clientId, d);
    await setRepeat(s.a, ruled.threadId, 'month');
    expect(await sweepRepeats(s.a.dal, later(0))).toBe(0); // 10 days since the last: not due
    await runLoops(s.a.dal, null, later(25));
    const alert = (await s.a.dal.find<AlertRow>('loop_alerts', { loop: 'reorders' })).find((x) => x.source === `counterparty:${reg.clientId}`)!;
    expect(alert.status).toBe('open');
    expect(await sweepRepeats(s.a.dal, later(25))).toBe(1); // 35 days since the last, their usual is 30
    const card = await last(s, reg.threadId);
    expect(card.approval_id).toBeTruthy();
    expect(card.content).toContain('5 × WIDGET-A at 12 USD');
    expect((await s.a.dal.find<AlertRow>('loop_alerts', { id: alert.id }))[0].status).toBe('done');
    expect(await sweepRepeats(s.a.dal, later(26))).toBe(0); // once for this order
    expect((await messages(s.a, few.threadId)).some((m) => m.approval_id)).toBe(false);
    expect((await messages(s.a, ruled.threadId)).filter((m) => m.approval_id)).toHaveLength(0); // its own rule decides, not the pattern
  } finally { offs.forEach((o) => o()); }
});

test('on the client page: the repeat chips set a rule and the page says when the next preview is; stopping works; and "look for things to chase" tells the truth when there is nothing', async () => {
  const s = await setup();
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    const c = await createClient(s.a, 'Acme', { email: 'a@client.example.test' });
    await orderAt(s, c.clientId, 3);
    const none = await go('/helpers/chase', {});
    expect(none.res.status).toBe(303);
    expect(none.res.headers.get('location')).toBe('/helpers?ok=chase.none');
    expect((await go('/helpers?ok=chase.none')).text).toContain('Nothing needs chasing right now.');
    const before = (await go(`/chat/t/${c.threadId}/client`)).text;
    expect(before).toContain('Do this again');
    expect(before).toContain('Every month');
    expect((await go(`/chat/t/${c.threadId}/repeat`, { every: 'month' })).res.status).toBe(303);
    expect((await go(`/chat/t/${c.threadId}/client`)).text).toContain('Repeating on day');
    await go(`/chat/t/${c.threadId}/repeat`, { every: 'stop' });
    expect((await go(`/chat/t/${c.threadId}/client`)).text).not.toContain('Repeating every');
  } finally { server.close(); }
});

test('"every month" is the same day of each month; a short month uses its last day', async () => {
  const { nextMonth } = await import('../chat/repeat.ts');
  expect(nextMonth(new Date('2026-11-14T10:00:00Z'), 14)).toBe('2026-12-14');
  expect(nextMonth(new Date('2026-12-20T10:00:00Z'), 20)).toBe('2027-01-20'); // over the year end
  expect(nextMonth(new Date('2027-01-31T10:00:00Z'), 31)).toBe('2027-02-28'); // a short month
  expect(nextMonth(new Date('2028-01-31T10:00:00Z'), 31)).toBe('2028-02-29'); // a leap year
  expect(nextMonth(new Date('2027-02-28T10:00:00Z'), 31)).toBe('2027-03-31'); // and back to the 31st
});
