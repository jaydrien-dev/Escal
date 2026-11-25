import { randomUUID } from 'node:crypto';
import { approve, createApproval } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { AUTOPILOT_MAX_PER_DAY } from '../config/asks.ts';
import { expect, test } from 'vitest';
import { messages } from '../chat/chat.ts';
import { autopilotList, setAutopilot, setKindRevoked, sweepAutopilot, trustRecord } from '../chat/autopilot.ts';
import { createClient } from '../chat/clients.ts';
import { doIt, prepareMessage, prepareQuote, type QuoteParser } from '../chat/session.ts';
import { setAllPaused } from '../agents/core.ts';
import { setFlag } from '../config/flags.ts';
import { appDb, org } from './helpers.ts';

// A routine kind of message that people keep approving unchanged goes by itself; nothing else does.
const parse: QuoteParser = async () => ({ lines: [{ item: 'WIDGET-A', quantity: 100, markup: 0.2 }] });
const later = new Date(Date.now() + 86_400_000);

async function setup() {
  const db = await appDb(); const a = (await org(db)).actor;
  const sup = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  await setFlag(a.dal, 'third_party_send', true, a.profileId);
  await setAutopilot(a, true);
  return a;
}
type A = Awaited<ReturnType<typeof setup>>;
const lastApproval = async (a: A, t: string) => [...(await messages(a, t))].reverse().find((m) => m.approval_id)!.approval_id!;
async function client(a: A, name: string) {
  const c = await createClient(a, name, { email: `${name.toLowerCase()}@client.example.test` });
  await prepareQuote(a, parse, c.threadId, 'quote 100 WIDGET-A at 20%');
  await doIt(a, c.threadId, await lastApproval(a, c.threadId)); // the quote itself is always a person's call
  return c;
}
const status = async (a: A, id: string) => (await a.dal.find<{ status: string }>('approvals', { id }))[0].status;

test('a routine kind goes by itself only after people approved it unchanged enough times; a quote never does', async () => {
  const a = await setup();
  const first = await client(a, 'First');
  await prepareMessage(a, first.threadId, 'reminder');
  const early = await lastApproval(a, first.threadId);
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // no history yet
  expect(await status(a, early)).toBe('pending');
  await doIt(a, first.threadId, early);
  for (const n of ['Two', 'Three', 'Four', 'Five']) { const c = await client(a, n); await prepareMessage(a, c.threadId, 'reminder'); await doIt(a, c.threadId, await lastApproval(a, c.threadId)); }
  expect((await trustRecord(a.dal)).get('reminder')).toEqual({ decided: 5, clean: 5 });

  const sixth = await client(a, 'Sixth'); // its quote waits for a person even now
  const quote = await lastApproval(a, sixth.threadId);
  await prepareMessage(a, first.threadId, 'reminder');
  const next = await lastApproval(a, first.threadId);
  expect(await sweepAutopilot(a.dal, new Date())).toBe(0); // held for a few minutes first
  expect(await sweepAutopilot(a.dal, later)).toBe(1);
  expect(await status(a, next)).toBe('approved');
  expect((await a.dal.find('audit_log', { action: 'autopilot.done' })).length).toBe(1);
  expect(sixth.threadId).toBeTruthy();
  expect(quote).toBeTruthy();
});

test('it stays still when sending is off or everything is paused', async () => {
  const a = await setup();
  await setFlag(a.dal, 'third_party_send', false, a.profileId);
  expect(await sweepAutopilot(a.dal, later)).toBe(0);
  await setFlag(a.dal, 'third_party_send', true, a.profileId);
  await setAutopilot(a, false);
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // the owner's yes is needed
  await setAutopilot(a, true);
  await setAllPaused(a, true);
  expect(await sweepAutopilot(a.dal, later)).toBe(0);
});

test('the owner can stop a kind at once, a daily limit holds, and money kinds can never earn trust', async () => {
  const { AUTOPILOT_KINDS } = await import('../config/asks.ts');
  for (const k of ['quote', 'payment', 'order', 'supplier_order', 'renewal', 'reply']) expect(AUTOPILOT_KINDS as readonly string[]).not.toContain(k);
  const a = await setup();
  const first = await client(a, 'First');
  for (const n of ['One', 'Two', 'Three', 'Four', 'Five']) { const c = await client(a, n); await prepareMessage(a, c.threadId, 'reminder'); await doIt(a, c.threadId, await lastApproval(a, c.threadId)); }
  await prepareMessage(a, first.threadId, 'reminder');
  const next = await lastApproval(a, first.threadId);
  expect((await autopilotList(a.dal)).find((k) => k.kind === 'reminder')!.state).toBe('earned');
  await setKindRevoked(a, 'reminder', true);
  expect((await autopilotList(a.dal)).find((k) => k.kind === 'reminder')!.state).toBe('stopped');
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // stopped: waits for a person
  expect(await status(a, next)).toBe('pending');
  await setKindRevoked(a, 'reminder', false);
  await expect(setKindRevoked(a, 'quote', true)).rejects.toThrow();
  expect(await sweepAutopilot(a.dal, later)).toBe(1);
});

const card = (a: A, step: string, after: unknown) => createApproval(a.dal, { step, createdBy: 'agent:admin', proposal: { change: 'File it', before: null, after, source: { type: 'document', ref: 'source_document:x', link: '/x' }, confidence: { score: 0.9, reason: 'test' }, suggested_action: 'approve' } });

test('a plain record card (filing) earns trust the same way, and needs no sending switch', async () => {
  const a = await setup();
  await setFlag(a.dal, 'third_party_send', false, a.profileId);
  for (let i = 0; i < 5; i++) await approve(a, await card(a, 'file_document', 'Invoices'));
  const pending = await card(a, 'file_document', 'Invoices');
  const empty = await card(a, 'file_document', null); // no answer to confirm: always a person
  expect(await sweepAutopilot(a.dal, later)).toBe(1);
  expect(await status(a, pending)).toBe('approved');
  expect(await status(a, empty)).toBe('pending');
  const money = await card(a, 'price_book_update', 'x'); // money never
  expect(await sweepAutopilot(a.dal, later)).toBe(0);
  expect(await status(a, money)).toBe('pending');
});

test('the daily limit holds: nothing over it goes by itself', async () => {
  const a = await setup();
  for (let i = 0; i < 5; i++) await approve(a, await card(a, 'file_document', 'Invoices'));
  for (let i = 0; i < AUTOPILOT_MAX_PER_DAY; i++) await appendAudit(a.dal, { actor: 'system:autopilot', action: 'autopilot.done', entity: `approval:${i}`, after: { kind: 'file_document' } });
  const waiting = await card(a, 'file_document', 'Invoices');
  expect(await sweepAutopilot(a.dal, new Date(Date.now() + 3_600_000))).toBe(0);
  expect(await status(a, waiting)).toBe('pending');
});

test('the owner\'s standing allowance: named kinds go with no warm-up, money kinds only under the per-item limit; nothing is set by default', async () => {
  const a = await setup();
  const { allowance, setAllowance } = await import('../chat/autopilot.ts');
  expect(await allowance(a.dal)).toEqual({ kinds: [], limit: 0, currency: 'MYR', daily: 0, silence: true });
  const c = await client(a, 'Ledger'); // its quote is approved by a person
  await prepareMessage(a, c.threadId, 'reminder'); // no history: it would normally wait
  const reminder = await lastApproval(a, c.threadId);
  const d = await createClient(a, 'Other', { email: 'other@client.example.test' });
  await prepareQuote(a, parse, d.threadId, 'quote 100 WIDGET-A at 20%'); // 480 in total
  const quote = await lastApproval(a, d.threadId);
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // nothing granted yet
  await setAllowance(a, ['reminder', 'quote', 'reply'], 100, 'USD'); // a written reply may now be granted (24 Nov 2026), so it is kept; something that is not a kind at all is dropped
  expect((await allowance(a.dal)).kinds).toEqual(['reminder', 'quote', 'reply']);
  expect(await sweepAutopilot(a.dal, later)).toBe(1); // the reminder goes; the quote is over 100
  expect(await status(a, reminder)).toBe('approved');
  expect(await status(a, quote)).toBe('pending');
  await setAllowance(a, ['quote'], 500, 'USD');
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // inside the limit, but no margin minimum is set, so it still waits
  expect(await status(a, quote)).toBe('pending');
  const { setMarginThreshold } = await import('../agents/sales.ts');
  await setMarginThreshold(a, 0.1); // a minimum of 10% over cost; the next quote is made at 20%
  const e = await createClient(a, 'Third', { email: 'third@client.example.test' });
  await prepareQuote(a, parse, e.threadId, 'quote 100 WIDGET-A at 20%');
  const good = await lastApproval(a, e.threadId);
  expect(await sweepAutopilot(a.dal, later)).toBe(1); // known margin, at or above the minimum, inside the limit: it goes
  expect(await status(a, good)).toBe('approved');
  expect(await status(a, quote)).toBe('pending'); // the first quote was made before any minimum was set, so it still waits
  expect((await a.dal.find<{ after: { allowance?: boolean } }>('audit_log', { action: 'autopilot.done' })).every((e) => e.after.allowance === true)).toBe(true);
  expect((await a.dal.find('audit_log', { action: 'allowance.set' })).length).toBe(2);
});

test('the allowance has a currency and an optional daily total (off by default); one tap allows the routine kinds', async () => {
  const a = await setup();
  const soon = new Date(Date.now() + 11 * 60_000); // audit times are the real clock, so the daily total is tested on today's date (only wrong in the last 11 minutes of a UTC day)
  const { allowance, setAllowance, allowRoutine } = await import('../chat/autopilot.ts');
  const { setMarginThreshold } = await import('../agents/sales.ts');
  await setMarginThreshold(a, 0.1);
  expect((await allowance(a.dal)).currency).toBe('MYR');
  await allowRoutine(a);
  expect((await allowance(a.dal)).kinds).toEqual(expect.arrayContaining(['reminder', 'confirmation', 'followup']));
  expect((await allowance(a.dal)).kinds).not.toContain('quote'); // money kinds are never in the one tap
  await expect(setAllowance(a, ['quote'], 500, 'EUR')).rejects.toThrow(/listed currencies/);
  const mk = async (n: string) => { const c = await createClient(a, n, { email: n.toLowerCase() + '@client.example.test' }); await prepareQuote(a, parse, c.threadId, 'quote 100 WIDGET-A at 20%'); return lastApproval(a, c.threadId); }; // 480 USD each
  const q1 = await mk('Aa');
  await setAllowance(a, ['quote'], 1000, 'MYR');
  expect(await sweepAutopilot(a.dal, soon)).toBe(0); // the quote is in USD, the allowance is in MYR
  await setAllowance(a, ['quote'], 1000, 'USD');
  const q2 = await mk('Bb'), q3 = await mk('Cc');
  await setAllowance(a, ['quote'], 1000, 'USD', 600); // a daily total of 600: one 480 quote fits, a second does not
  expect(await sweepAutopilot(a.dal, soon)).toBe(1);
  expect(await sweepAutopilot(a.dal, soon)).toBe(0);
  const s = [await status(a, q1), await status(a, q2), await status(a, q3)];
  expect(s.filter((x) => x === 'approved').length).toBe(1);
  await setAllowance(a, ['quote'], 1000, 'USD', 0); // the daily total is off: the rest go
  expect(await sweepAutopilot(a.dal, soon)).toBe(2);
});
