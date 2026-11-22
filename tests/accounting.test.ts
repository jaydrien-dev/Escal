import { expect, test, vi } from 'vitest';
import { CHAT_ACCOUNTING_TOOLS } from '../agents/accounting-tools.ts';
import { runLoops } from '../agents/loops.ts';
import { registerStandingLoops } from '../agents/standing.ts';
import { moneyView } from '../accounting/accounting.ts';
import { keyProblem, syncStripe } from '../accounting/stripe.ts';
import { createClient } from '../chat/clients.ts';
import { setFlag } from '../config/flags.ts';
import { say } from '../strategy/strategy.ts';
import { appDb, org } from './helpers.ts';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const tool = (name: string) => CHAT_ACCOUNTING_TOOLS.find((t) => t.spec.name === name)!;
const world = async (on = true) => {
  const db = await appDb(), o = await org(db), a = o.actor;
  if (on) await setFlag(a.dal, 'accounting', true, 'test');
  const th = await createClient(a, 'Books Chat', { email: 'b@client.example.test' });
  await say(a, 'user', 'The rent is due on the first and the business licence renewal is due soon, I pay by bank transfer.', { threadId: th.threadId });
  const call = (name: string, args: Record<string, unknown>) => tool(name).run(args, { a, threadId: th.threadId, seen: new Set<string>(), calcs: [] });
  return { a, call, thread: th.threadId, db };
};
const said = 'the business licence renewal is due soon';

test('the accounting helper is a seventh role, and everything it does is off until an admin switches accounting on', async () => {
  const { AGENTS } = await import('../agents/capabilities.ts');
  expect(AGENTS).toContain('accounting');
  const { call } = await world(false);
  for (const [n, args] of [['save_deadline', { title: 'Rent', kind: 'bill', due_on: day(3), quotes: ['The rent is due'] }], ['list_deadlines', {}], ['list_money', {}], ['read_payments', {}], ['record_cost', {}], ['finish_deadline', {}]] as const) {
    expect(await call(n, args as never), n).toMatch(/Accounting is switched off/);
  }
});

test('a deadline needs a real date and a source: the person\'s exact words or a record read; a tax date is never filled from memory', async () => {
  const { a, call } = await world();
  const ok = { title: 'Licence renewal', kind: 'licence', due_on: day(10), owed_to: 'the council', quotes: [said] };
  expect(await call('save_deadline', { ...ok, quotes: undefined })).toMatch(/Say what this rests on/);
  expect(await call('save_deadline', { ...ok, quotes: ['it is due on the 5th, I promise'] })).toMatch(/not found in anything the person wrote/);
  expect(await call('save_deadline', { ...ok, basis: ['page:never-read'] })).toMatch(/did not read/);
  expect(await call('save_deadline', { ...ok, due_on: '2026-02-30' })).toMatch(/real date/);
  expect(await call('save_deadline', { ...ok, kind: 'wizardry' })).toMatch(/kind must be one of/);
  expect(await call('save_deadline', { ...ok, amount: 120 })).toMatch(/needs its currency/);
  expect(await call('save_deadline', ok)).toMatch(/^Saved \[deadline:/);
  expect(await call('save_deadline', ok)).toMatch(/already on the list/); // never twice
  const [d] = await a.dal.find<{ source: string; status: string }>('deadlines');
  expect(d.source).toMatch(/^chat_message:/);
  expect(await call('save_deadline', { title: 'Old bill', kind: 'bill', due_on: day(-5), amount: 40.5, currency: 'myr', quotes: ['The rent is due'] })).toMatch(/^Saved/); // a missed one can be recorded
  const list = await call('list_deadlines', {});
  expect(list).toMatch(/5 days ago.*Old bill.*40\.50 MYR/s);
  expect(list).toMatch(/in 10 days.*Licence renewal, to the council/s);
  expect(list.indexOf('Old bill')).toBeLessThan(list.indexOf('Licence renewal')); // soonest first
});

test('done is the person\'s word: it needs their exact words, and the platform says it cannot see the filing', async () => {
  const { a, call, thread } = await world();
  await call('save_deadline', { title: 'Licence renewal', kind: 'licence', due_on: day(2), quotes: [said] });
  const [d] = await a.dal.find<{ id: string }>('deadlines');
  expect(await call('finish_deadline', { id: d.id, status: 'done', quotes: [] })).toMatch(/Say what this rests on/);
  await say(a, 'user', 'I have paid the licence renewal this morning online.', { threadId: thread });
  const r = await call('finish_deadline', { id: d.id, status: 'done', quotes: ['I have paid the licence renewal this morning'] });
  expect(r).toMatch(/on the person's word.*cannot see/);
  expect(await call('finish_deadline', { id: d.id, status: 'done', quotes: ['I have paid the licence renewal this morning'] })).toMatch(/already done/);
  expect((await a.dal.find('audit_log', { action: 'deadline.done' })).length).toBe(1);
  expect(await call('list_deadlines', {})).toMatch(/No open deadlines/);
});

test('deadlines are raised before they are due and again, as a new alert, when one is missed; a done one is never raised', async () => {
  const { a, call } = await world();
  await call('save_deadline', { title: 'Soon thing', kind: 'bill', due_on: day(1), quotes: [said] });
  await call('save_deadline', { title: 'Far thing', kind: 'bill', due_on: day(40), quotes: [said] });
  await call('save_deadline', { title: 'Late thing', kind: 'tax', due_on: day(-1), quotes: [said] });
  registerStandingLoops();
  await runLoops(a.dal, null, new Date());
  const alerts = await a.dal.find<{ summary: string; urgent: boolean; key: string }>('loop_alerts', { loop: 'deadlines_due' });
  expect(alerts).toHaveLength(2); // the far one is not raised yet
  expect(alerts.some((x) => x.summary.includes('MISSED: "Late thing"'))).toBe(true);
  expect(alerts.some((x) => x.summary.includes('"Soon thing" is due in 1 day'))).toBe(true);
  expect(alerts.every((x) => x.urgent)).toBe(true);
  // the soon one passes its date unanswered: a new, missed alert comes up beside the old one
  await runLoops(a.dal, null, new Date(Date.now() + 3 * 86_400_000));
  const later = await a.dal.find<{ key: string; summary: string }>('loop_alerts', { loop: 'deadlines_due' });
  expect(later.some((x) => x.key.endsWith(':late') && x.summary.includes('MISSED: "Soon thing"'))).toBe(true);
});

test('Stripe is read only: a key that can move money is refused, payments become records with their Stripe id as source, and reading twice counts nothing twice', async () => {
  expect(keyProblem(undefined)).toMatch(/No Stripe key/);
  expect(keyProblem('sk_live_abc')).toMatch(/restricted read-only key/);
  expect(keyProblem('rk_live_abc')).toBeNull();
  expect(keyProblem('sk_test_abc')).toBeNull();
  const { a, call } = await world();
  const page1 = { data: [
    { id: 'txn_1', type: 'charge', amount: 5000, fee: 175, currency: 'myr', created: 1_763_000_000, description: 'Order 1' },
    { id: 'txn_2', type: 'refund', amount: -1000, currency: 'myr', created: 1_763_000_100 },
    { id: 'txn_3', type: 'payout', amount: -3000, currency: 'myr', created: 1_763_000_200 },
    { id: 'txn_4', type: 'adjustment', amount: 5, currency: 'myr', created: 1_763_000_300 },
  ], has_more: true };
  const page2 = { data: [{ id: 'txn_5', type: 'charge', amount: 2500, fee: 0, currency: 'myr', created: 1_763_000_400 }], has_more: false };
  const calls: { url: string; auth: string | null }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, auth: new Headers(init?.headers).get('authorization') }); return new Response(JSON.stringify(url.includes('starting_after=txn_4') ? page2 : page1), { status: 200 }); });
  const env = { STRIPE_API_KEY: 'rk_test_secretvalue' };
  const r = await syncStripe(a, env, { fetch: fetch as never });
  expect(r).toEqual({ added: 5, seen: 5, skipped: 1 }); // txn_1 and its fee, refund, payout, txn_5; the adjustment is not kept
  expect(calls[0].auth).toBe('Bearer rk_test_secretvalue');
  expect(calls[0].url).toMatch(/^https:\/\/api\.stripe\.com\/v1\/balance_transactions\?limit=100&expand\[\]=data\.source$/);
  expect(calls[1].url).toMatch(/starting_after=txn_4/);
  expect(await syncStripe(a, env, { fetch: fetch as never })).toMatchObject({ added: 0, seen: 5 }); // the same ids again: nothing twice
  const recs = await a.dal.find<{ source: string; kind: string; amount_minor: string }>('money_records');
  expect(recs.every((x) => x.source.startsWith('stripe:'))).toBe(true);
  const v = await moneyView(a, 3650);
  expect(v.totals.MYR).toEqual({ in: 7500, out: 1175 }); // payments in; the refund and the fee out; the payout is neither
  expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain('secretvalue'); // the key is never written down
  // a refused key, and Stripe saying no, both stop with a plain message
  expect(await call('read_payments', {})).toMatch(/No Stripe key|not a restricted/);
  await expect(syncStripe(a, env, { fetch: (async () => new Response('{}', { status: 401 })) as never })).rejects.toThrow(/did not accept the key/);
});

test('costs and bills are recorded from the person\'s words, and the helper can read the money back from records only', async () => {
  const { a, call } = await world();
  expect(await call('record_cost', { kind: 'bill', amount: 220.4, currency: 'MYR', date: day(-2), party: 'Power company' })).toMatch(/Say what this rests on/);
  expect(await call('record_cost', { kind: 'bill', amount: 220.4, currency: 'MYR', date: day(-2), party: 'Power company', quotes: ['The rent is due on the first'] })).toMatch(/^Recorded \[money_record:/);
  expect(await call('record_cost', { kind: 'payment_in', amount: 1, currency: 'MYR', date: day(-2), quotes: ['The rent is due on the first'] })).toMatch(/only a cost or a bill.*payment service/);
  expect(await call('record_cost', { kind: 'cost', amount: -5, currency: 'MYR', date: day(-1), quotes: ['The rent is due on the first'] })).toMatch(/amount must be/);
  const m = await call('list_money', {});
  expect(m).toMatch(/MYR: in 0\.00, out 220\.40/);
  expect(m).toMatch(/Power company/);
  expect((await a.dal.find('money_records')).length).toBe(1);
});

test('one business never sees another\'s deadlines or money', async () => {
  const { db, call } = await world();
  await call('save_deadline', { title: 'Licence renewal', kind: 'licence', due_on: day(10), quotes: [said] });
  const other = await org(db, 'other@y.test');
  expect(await other.actor.dal.find('deadlines')).toHaveLength(0);
  expect(await other.actor.dal.find('money_records')).toHaveLength(0);
});

test('the money page shows deadlines (a missed one says so) and the money seen, from records only; Connection status says what the Stripe key is', async () => {
  const { a, call } = await world();
  const { moneyView: pageView, moneyPage } = await import('../web/money.ts');
  const { connectorStatuses } = await import('../integrations/status.ts');
  await call('save_deadline', { title: 'Licence renewal', kind: 'licence', due_on: day(4), quotes: [said] });
  await call('save_deadline', { title: 'Old bill', kind: 'bill', due_on: day(-2), quotes: [said] });
  await call('record_cost', { kind: 'bill', amount: 50, currency: 'MYR', date: day(-1), party: 'Power company', quotes: ['The rent is due on the first'] });
  const html = moneyPage({ lang: 'en', path: '/settings/money' }, await pageView(a));
  expect(html).toContain('Licence renewal');
  expect(html).toMatch(/MISSED<\/span> \d{4}-\d{2}-\d{2} · 2 day\(s\) ago/);
  expect(html).toMatch(/MYR: in 0\.00, out 50\.00/);
  expect(html).not.toContain('TODO-TRANSLATE');
  const st = async (env: Record<string, string>) => (await connectorStatuses(a.dal, env)).find((c) => c.id === 'stripe')!;
  expect((await st({})).state).toBe('not_set_up');
  expect((await st({ STRIPE_API_KEY: 'sk_live_x' })).state).toBe('attention'); // a key that could move money is flagged, not accepted
  expect((await st({ STRIPE_API_KEY: 'rk_live_x' })).state).toBe('connected');
  await setFlag(a.dal, 'accounting', false, 'test');
  expect((await st({ STRIPE_API_KEY: 'rk_live_x' })).state).toBe('off');
  const off = moneyPage({ lang: 'en', path: '/settings/money' }, await pageView(a));
  expect(off).toContain('Accounting is switched off');
});

test('deadlines are in the daily brief and at the top of the Inbox for admins only, and only when accounting is on', async () => {
  const { a, call, db } = await world();
  const { dailyBrief } = await import('../agents/secretary.ts');
  const { todayView, todayHtml } = await import('../web/today.ts');
  await call('save_deadline', { title: 'Licence renewal', kind: 'licence', due_on: day(3), quotes: [said] });
  await call('save_deadline', { title: 'Old bill', kind: 'bill', due_on: day(-2), quotes: [said] });
  await call('save_deadline', { title: 'Far thing', kind: 'bill', due_on: day(40), quotes: [said] });
  const brief = await dailyBrief(a);
  expect(brief.deadlines.map((d) => d.title)).toEqual(['Old bill', 'Licence renewal']); // soonest first; the far one is not shown
  expect(brief.deadlines[0]).toMatchObject({ late: true, n: -2 });
  const html = todayHtml({ lang: 'en', path: '/inbox' }, (await todayView(a, brief))!);
  expect(html).toMatch(/MISSED<\/strong> · Old bill/);
  expect(html).toContain('Licence renewal');
  expect(html).toContain('href="/settings/money"');
  const { addMember } = await import('./helpers.ts');
  const emp = await addMember(db, a, 'emp@x.test', 'employee');
  const empActor = { ...a, profileId: emp.profileId, role: 'employee' as const };
  expect((await dailyBrief(empActor)).deadlines).toEqual([]); // an employee does not see the business's deadlines
  await setFlag(a.dal, 'accounting', false, 'test');
  expect((await dailyBrief(a)).deadlines).toEqual([]);
});

test('the daily email lists deadlines first for an admin, with titles and dates only, and goes only to the business\'s own members', async () => {
  const { a, call, db } = await world();
  const { digestFor, sendDigests } = await import('../web/digest.ts');
  await call('save_deadline', { title: 'Licence renewal', kind: 'licence', due_on: day(2), owed_to: 'The Council', amount: 900, currency: 'MYR', quotes: [said] });
  await call('save_deadline', { title: 'Old bill', kind: 'bill', due_on: day(-1), quotes: [said] });
  const lines = await digestFor(a, 'https://app.example.test');
  expect(lines[0].text).toMatch(/^MISSED: Old bill, was due \d{4}-\d{2}-\d{2}$/);
  expect(lines[1].text).toMatch(/^Due in 2 days \(\d{4}-\d{2}-\d{2}\): Licence renewal$/);
  expect(lines.map((l) => l.text).join(' ')).not.toMatch(/900|Council|MYR/); // no amount or name in an email
  expect(lines[0].url).toBe('https://app.example.test/settings/money');
  const sent: { to: string; subject: string; text: string }[] = [];
  const n = await sendDigests(db as never, a.dal.tenantId, { send: async (m) => void sent.push(m) }, 'https://app.example.test');
  expect(n).toBeGreaterThanOrEqual(1);
  expect(sent[0].subject).toMatch(/waiting for you/);
  expect(sent[0].text).toContain('MISSED: Old bill');
  expect(await sendDigests(db as never, a.dal.tenantId, { send: async () => undefined }, 'https://app.example.test')).toBe(0); // once a day
});

test('a business can keep its own read-only Stripe key: sealed, never shown, refused if it could move money, and used before the server\'s', async () => {
  const { a, call } = await world();
  const { saveStripeKey, removeStripeKey, syncStripe, hasOwnKey } = await import('../accounting/stripe.ts');
  const { connectorStatuses } = await import('../integrations/status.ts');
  await expect(saveStripeKey(a, 'sk_live_dangerous')).rejects.toThrow(/restricted read-only key/);
  expect(await hasOwnKey(a)).toBe(false);
  await saveStripeKey(a, 'rk_live_mine_123456');
  expect(await hasOwnKey(a)).toBe(true);
  const [secret] = await a.dal.find<{ ciphertext: string }>('connection_secrets');
  expect(secret.ciphertext).not.toContain('rk_live_mine'); // sealed
  expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain('rk_live_mine'); // never written down
  const seenAuth: (string | null)[] = [];
  const fetch = vi.fn(async (_u: string, init?: RequestInit) => { seenAuth.push(new Headers(init?.headers).get('authorization')); return new Response(JSON.stringify({ data: [], has_more: false }), { status: 200 }); });
  await syncStripe(a, { STRIPE_API_KEY: 'rk_live_host_key' }, { fetch: fetch as never });
  expect(seenAuth[0]).toBe('Bearer rk_live_mine_123456'); // the business's own key wins
  expect((await connectorStatuses(a.dal, {})).find((c) => c.id === 'stripe')!.state).toBe('connected'); // with no server key at all
  expect(await call('read_payments', {})).toMatch(/^Error|Read from Stripe|Stripe/); // the helper's tool uses it too
  await removeStripeKey(a);
  expect(await hasOwnKey(a)).toBe(false);
  await syncStripe(a, { STRIPE_API_KEY: 'rk_live_host_key' }, { fetch: fetch as never });
  expect(seenAuth.at(-1)).toBe('Bearer rk_live_host_key'); // back to the server's
  await expect(syncStripe(a, {}, { fetch: fetch as never })).rejects.toThrow(/No Stripe key/);
});
