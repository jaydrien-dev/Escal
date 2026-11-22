import { expect, test } from 'vitest';
import { sweepSignals } from '../accounting/signals.ts';
import { saveStripeKey } from '../accounting/stripe.ts';
import { alertsFor } from '../agents/loops.ts';
import { setFlag } from '../config/flags.ts';
import { appDb, org } from './helpers.ts';

const now = new Date();
const unix = Math.floor(now.getTime() / 1000);
const reply = (data: unknown[], status = 200) => (async () => new Response(JSON.stringify({ data, has_more: false }), { status })) as never;
const world = async () => { const o = await org(await appDb()); await setFlag(o.actor.dal, 'accounting', true, 'test'); return o.actor; };

test('a payment that really arrived becomes one alert citing its record; old ones and repeats are not news; nothing is marked paid', async () => {
  const a = await world();
  const env = { STRIPE_API_KEY: 'rk_test_x' };
  const data = [{ id: 'txn_new', type: 'charge', amount: 5000, fee: 0, currency: 'myr', created: unix }, { id: 'txn_old', type: 'charge', amount: 900, currency: 'myr', created: unix - 30 * 86400 }];
  expect(await sweepSignals(a.dal, env, { fetch: reply(data) }, now)).toBe(1);
  expect(await sweepSignals(a.dal, env, { fetch: reply(data) }, now)).toBe(0); // read again: nothing new, nothing twice
  const alerts = await alertsFor(a);
  expect(alerts).toHaveLength(1);
  expect(alerts[0].summary).toMatch(/50\.00 MYR/);
  expect(alerts[0].source).toMatch(/^money_record:/);
  expect(await a.dal.find('client_payments')).toHaveLength(0); // the platform never marks a client paid
});

test('nothing connected is quiet; a service that cannot be read is said so, never assumed', async () => {
  const a = await world();
  expect(await sweepSignals(a.dal, {}, {}, now)).toBe(0);
  expect(await a.dal.find('audit_log', { action: 'signals.unreadable' })).toHaveLength(0);
  expect(await sweepSignals(a.dal, { STRIPE_API_KEY: 'sk_live_dangerous' }, {}, now)).toBe(0); // host key that could move money: refused, audited
  expect(await a.dal.find('audit_log', { action: 'signals.unreadable' })).toHaveLength(1);
  await saveStripeKey(a, 'rk_live_mine_123456'); // the business's own key, which Stripe then refuses
  await sweepSignals(a.dal, {}, { fetch: reply([], 401) }, now);
  const alerts = await alertsFor(a);
  expect(alerts.map((x) => x.summary)).toEqual(['Payments could not be read from Stripe']);
  expect(alerts[0].reason).toMatch(/nothing is assumed/);
});

test('a payment is matched to a client only when exactly one open quote equals it; two matches are not guessed between', async () => {
  const { createClient } = await import('../chat/clients.ts');
  const a = await world();
  const env = { STRIPE_API_KEY: 'rk_test_x' };
  const quote = async (name: string, sell: number, status = 'approved') => {
    const c = await createClient(a, name, { email: `${name.toLowerCase().replace(/ /g, '')}@client.example.test` });
    await a.dal.insert('quotes', { id: crypto.randomUUID(), client_id: c.clientId, items: [{ item: 'item-one', quantity: 2, sell, currency: 'MYR' }], status });
    return c;
  };
  const one = await quote('Alpha Co', 100);      // 200.00 MYR
  await quote('Beta Co', 100, 'draft');          // a draft is not owed
  await quote('Gamma Co', 50);                   // 100.00
  await quote('Delta Co', 50);                   // 100.00: the same as Gamma
  const data = [{ id: 'txn_a', type: 'charge', amount: 20000, currency: 'myr', created: unix }, { id: 'txn_g', type: 'charge', amount: 10000, currency: 'myr', created: unix }, { id: 'txn_x', type: 'charge', amount: 7777, currency: 'myr', created: unix }];
  await sweepSignals(a.dal, env, { fetch: reply(data) }, now);
  const by = Object.fromEntries((await alertsFor(a)).map((x) => [x.summary.match(/\d+\.\d\d/)![0], x]));
  expect(by['200.00'].summary).toMatch(/matches Alpha Co/);
  expect(by['200.00'].link).toBe(`/chat/t/${one.threadId}`);
  expect(by['100.00'].summary).not.toMatch(/matches/);
  expect(by['100.00'].reason).toMatch(/More than one client/);
  expect(by['77.77'].reason).toMatch(/No quote/);
  // The single exact match is marked received by itself (20 Nov 2026); the 100.00 pair and the unmatched one are not.
  expect(await a.dal.find('approvals', { step: 'payment_received' })).toHaveLength(0);
  const pays = await a.dal.find<{ status: string; amount: string | number; counterparty_id: string; note: string | null }>('client_payments');
  expect(pays).toHaveLength(1);
  const [pay] = pays;
  expect(pay).toMatchObject({ status: 'received', counterparty_id: one.clientId });
  expect(Number(pay.amount)).toBe(200);
  expect((await a.dal.find<{ content: string }>('chat_messages', { thread_id: one.threadId })).some((m) => /payment service shows a payment of exactly that amount .stripe:txn_a./.test(m.content))).toBe(true);
  expect((await a.dal.find<{ stage: string }>('counterparties', { id: one.clientId }))[0].stage).toBe('Paid');
});

// --- the calendar as a signal -----------------------------------------------------------------------------------------
const jevStub = async () => { const { allowPrivacy } = await import('./helpers.ts'); return allowPrivacy({ threshold: 0.7, client: { async call(_s: unknown, qs: { q: { criteria: object } }) { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys(qs.q.criteria)[0], confidence: 0.95 } } }; } } } as never); };
const addEvent = async (a: Awaited<ReturnType<typeof world>>, key: string, title: string, start: Date, end: Date) => {
  const { addItem } = await import('../memory/memory.ts');
  await addItem(a, await jevStub(), { type: 'fact', entityKey: `event:google:c/${key}`, field: 'event', value: { title, start: start.toISOString(), end: end.toISOString() }, validFrom: start.toISOString().slice(0, 10), validTo: end.toISOString().slice(0, 10), sourceReference: `calendar_event:google:c/${key}`, author: 'agent:calendar' });
};

test('a meeting in the next day that names exactly one client raises one alert to their chat; other titles and far-off ones do not', async () => {
  const { createClient } = await import('../chat/clients.ts');
  const { sweepMeetings } = await import('../chat/clientmeetings.ts');
  const a = await world();
  const c = await createClient(a, 'Alpha Co', { email: 'alpha@client.example.test' });
  const h = 3_600_000;
  await addEvent(a, 'm1', 'Call with Alpha Co about the order', new Date(now.getTime() + 2 * h), new Date(now.getTime() + 3 * h));
  await addEvent(a, 'm2', 'Dentist', new Date(now.getTime() + 4 * h), new Date(now.getTime() + 5 * h));
  await addEvent(a, 'm3', 'Alpha Co review', new Date(now.getTime() + 72 * h), new Date(now.getTime() + 73 * h));
  expect(await sweepMeetings(a.dal, now)).toBe(1);
  expect(await sweepMeetings(a.dal, now)).toBe(0); // once
  const [al] = await alertsFor(a);
  expect(al.summary).toMatch(/Call with Alpha Co/);
  expect(al.link).toBe(`/chat/t/${c.threadId}`);
  expect(al.draft).toMatch(/^Agenda: Call with Alpha Co/);
  expect(al.draft).not.toMatch(/margin|cost/i);
  // after it has ended: one thank-you card in their chat, once
  await addEvent(a, 'm4', 'Alpha Co lunch', new Date(now.getTime() - 3 * h), new Date(now.getTime() - 2 * h));
  expect(await sweepMeetings(a.dal, now)).toBe(1);
  expect(await sweepMeetings(a.dal, now)).toBe(0);
  const cards = await a.dal.find<{ step: string }>('approvals', { step: 'message_review' });
  expect(cards).toHaveLength(1);
  expect(await a.dal.find('audit_log', { action: 'meeting.followup_offered' })).toHaveLength(1);
});

test('a calendar that could not be read is said so, and a proposed event that clashes is not prepared', async () => {
  const { runLoops } = await import('../agents/loops.ts');
  const { registerStandingLoops } = await import('../agents/standing.ts');
  const { open } = await import('../integrations/integrations.ts');
  const a = await world();
  const id = await open(a.dal, a.profileId, 'google_workspace', ['calendar.readonly']);
  await a.dal.insert('workplace_accounts', { connection_id: id, auth: 'google', username: 'me@x.test', calendars: [{ id: 'c', name: 'Work' }], last_error: 'Google refused the sign-in.' });
  registerStandingLoops();
  await runLoops(a.dal, {} as never);
  expect((await alertsFor(a)).map((x) => x.summary)).toContain('The calendar of me@x.test could not be read');
  // the clash check in add_calendar_event
  const { SPECS } = await import('../agents/team.ts');
  const add = SPECS.admin.tools.find((x) => x.spec.name === 'add_calendar_event')!;
  const start = new Date(now.getTime() + 48 * 3_600_000);
  await addEvent(a, 'k1', 'Supplier call', start, new Date(start.getTime() + 3_600_000));
  let proposed = 0;
  const ctx = { a, deps: { addCalendarEvent: async () => { proposed++; return 'card1'; } }, task: { id: 't' } } as never;
  const clash = await add.run({ title: 'Visit', start: new Date(start.getTime() + 1_800_000).toISOString(), end: new Date(start.getTime() + 5_400_000).toISOString() }, ctx);
  expect(clash).toMatch(/clashes with "Supplier call"/);
  const free = await add.run({ title: 'Visit', start: new Date(start.getTime() + 7_200_000).toISOString(), end: new Date(start.getTime() + 10_800_000).toISOString() }, ctx);
  expect(free).toMatch(/Prepared a card/);
  expect(proposed).toBe(1);
});
