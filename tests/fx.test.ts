import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { fxRate, listFx, setFxRate } from '../agents/fx.ts';
import { messages, send, type ChatDeps } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import type { ParsedLine, QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// Exchange rates (founder, 13 Nov 2026): set by an admin, dated, never guessed.
async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const employee = await authenticate(db, (await addMember(db, admin, 'e@x.test', 'employee')).token);
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  const c = await createClient(employee, 'Acme');
  return { admin, employee, ...c };
}

test('only an admin sets a rate; codes and numbers are checked; the newest rate wins, it works both ways round, and with none set there is no answer', async () => {
  const { admin, employee } = await setup();
  await expect(setFxRate(employee, { from: 'USD', to: 'MYR', rate: 4.7 })).rejects.toThrow();
  await expect(setFxRate(admin, { from: 'US', to: 'MYR', rate: 4.7 })).rejects.toThrow(/three-letter/);
  await expect(setFxRate(admin, { from: 'USD', to: 'USD', rate: 1 })).rejects.toThrow(/different/);
  await expect(setFxRate(admin, { from: 'USD', to: 'MYR', rate: 0 })).rejects.toThrow(/above zero/);
  expect(await fxRate(admin, 'USD', 'MYR')).toBeNull(); // nothing is guessed
  expect(await fxRate(admin, 'USD', 'USD')).toMatchObject({ rate: 1 });
  await setFxRate(admin, { from: 'usd', to: 'myr', rate: 4.5 });
  await setFxRate(admin, { from: 'USD', to: 'MYR', rate: 4.7 });
  expect((await fxRate(admin, 'USD', 'MYR'))!.rate).toBe(4.7);
  expect((await fxRate(admin, 'MYR', 'USD'))!.rate).toBeCloseTo(1 / 4.7, 10);
  expect(await fxRate(admin, 'USD', 'SGD')).toBeNull(); // never through a third currency
  expect((await listFx(admin)).length).toBe(2); // the older rate stays as the record
  expect((await admin.dal.find<{ action: string }>('audit_log')).filter((e) => e.action === 'fx.rate_set').length).toBe(2);
});

const parser = (cur?: string): QuoteParser => async (text, items) => {
  const lines: ParsedLine[] = [];
  if (items.find((i) => text.includes(i))) lines.push({ item: 'item-one', quantity: 10, markup: 0.2 });
  if (text.includes('survey')) lines.push({ item: 'survey', custom: true, quantity: 1, sell: 60, cost: 40, currency: 'SGD' });
  return { lines, ...(cur ? { currency: cur } : {}) };
};
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'quote', confidence: 0.95 } } }; } } });
const deps = (q: QuoteParser) => ({ jev, quoter: q, drafter: undefined as never, writer: undefined as never }) as ChatDeps;
const last = async (u: Parameters<typeof messages>[0], t: string) => (await messages(u, t)).at(-1)!;

test('lines in two currencies stop and name the missing rate; once an admin sets it, they are converted at that rate, shown, and the margin is the same', async () => {
  const { admin, employee, threadId } = await setup();
  await send(employee, deps(parser()), 'quote item-one and a survey', threadId);
  expect((await last(employee, threadId)).content).toContain('No exchange rate is set for SGD to USD');
  expect((await admin.dal.find('quotes')).length).toBe(0); // nothing was made
  await setFxRate(admin, { from: 'USD', to: 'SGD', rate: 1.5 }); // the other way round is enough
  await send(employee, deps(parser()), 'quote item-one and a survey', threadId);
  const m = await last(employee, threadId);
  expect(m.approval_id).toBeTruthy();
  expect(m.content).toContain('10 × item-one at 12 USD per kg');
  expect(m.content).toContain('1 × survey at 40 USD (one-off'); // 60 SGD / 1.5
  expect(m.content).toContain('survey: converted from SGD to USD at 0.6667');
  expect(m.content).toContain('Total 160 USD');
  expect(m.content).toContain('Margin 26.3% over cost'); // revenue 120 + 40, cost 100 + 26.67 (the survey cost 40 SGD converted at the same rate)
});

test('asking for the whole quote in another currency converts the lines at the admin rate, or stops and says the rate is missing', async () => {
  const { admin, employee, threadId } = await setup();
  await send(employee, deps(parser('MYR')), 'quote item-one in MYR', threadId);
  expect((await last(employee, threadId)).content).toContain('No exchange rate is set for USD to MYR');
  await setFxRate(admin, { from: 'USD', to: 'MYR', rate: 4.7 });
  await send(employee, deps(parser('MYR')), 'quote item-one in MYR', threadId);
  const m = await last(employee, threadId);
  expect(m.content).toContain('10 × item-one at 56.4 MYR per kg'); // 12 USD x 4.7
  expect(m.content).toContain('converted from USD to MYR at 4.7');
  expect(m.content).toContain('Margin 20.0% over cost');
  const [q] = await admin.dal.find<{ items: { orig_currency: string; fx_rate: number; fx_as_of: string }[] }>('quotes');
  expect(q.items[0]).toMatchObject({ orig_currency: 'USD', fx_rate: 4.7 });
  expect(q.items[0].fx_as_of).toMatch(/^\d{4}-\d\d-\d\d$/); // the line says which day's rate it used
});
