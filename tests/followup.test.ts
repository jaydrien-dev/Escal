import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { messages } from '../chat/chat.ts';
import { createClient, getClient, setClientStage } from '../chat/clients.ts';
import { businessDaysBetween, sweepQuiet } from '../chat/followup.ts';
import { intakeClientMail } from '../chat/intake.ts';
import { doIt, prepareQuote, type QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { setDailyLimit } from '../workflows/usage.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  return { db, admin, employee };
}
type S = Awaited<ReturnType<typeof setup>>;
const quoter: QuoteParser = async (text, items) => {
  const item = items.find((i) => text.toLowerCase().includes(i.toLowerCase()));
  return item ? { lines: [{ item, quantity: Number(text.match(/(\d+)/)?.[1] ?? 1), markup: 0.2 }] } : { lines: [] };
};
const writer = { model: 'm', promptVersion: 'p', async write() { return 'Thank you for your email. We will come back to you on the delivery date.'; } };
const later = (days: number) => new Date(Date.now() + days * 86_400_000);
const lastCard = async (s: S, threadId: string) => (await messages(s.employee, threadId)).at(-1)!;
const jevClient: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'client', confidence: 0.95 } } }; } } });

// A client with an approved quote, at Quoted: the starting point of the quiet-quote tests.
async function quoted(s: S, name = 'Acme', email = 'buyer@acme.test') {
  const c = await createClient(s.employee, name, { email });
  await prepareQuote(s.employee, quoter, c.threadId, 'quote 10 item-one at 20%');
  await doIt(s.employee, c.threadId, (await lastCard(s, c.threadId)).approval_id!);
  expect((await getClient(s.employee, c.clientId)).stage).toBe('Quoted');
  return c;
}

test('business days skip the weekend', () => {
  const d = (s: string) => new Date(`${s}T10:00:00Z`);
  expect(businessDaysBetween(d('2026-11-13'), d('2026-11-16'))).toBe(1); // Friday to Monday
  expect(businessDaysBetween(d('2026-11-09'), d('2026-11-12'))).toBe(3); // Monday to Thursday
  expect(businessDaysBetween(d('2026-11-14'), d('2026-11-16'))).toBe(0); // Saturday to Monday
  expect(businessDaysBetween(d('2026-11-09'), d('2026-11-09'))).toBe(0);
});

test('a quote met by silence gets a follow-up drafted; it waits, never repeats while waiting, and stops at the cap', async () => {
  const s = await setup();
  const c = await quoted(s);
  expect(await sweepQuiet(s.admin.dal, new Date())).toBe(0); // no time has passed
  expect(await sweepQuiet(s.admin.dal, later(1))).toBe(0); // at most one business day, whichever day today is
  expect(await sweepQuiet(s.admin.dal, later(14))).toBe(1);
  const card = await lastCard(s, c.threadId);
  expect(card.content).toContain('has not replied to the quote');
  expect(card.content).toContain('10 × item-one at 12 USD per kg'); // fixed wording from the approved quote
  expect(card.content).not.toMatch(/margin|cost price/i);
  expect(card.approval_id).toBeTruthy();
  expect(await sweepQuiet(s.admin.dal, later(15))).toBe(0); // the first is still waiting for a person
  await doIt(s.employee, c.threadId, card.approval_id!);
  expect((await lastCard(s, c.threadId)).content).toContain('nothing was sent'); // sending is off, said plainly
  expect(await sweepQuiet(s.admin.dal, later(30))).toBe(1); // a second one, long after the first
  await doIt(s.employee, c.threadId, (await lastCard(s, c.threadId)).approval_id!);
  expect(await sweepQuiet(s.admin.dal, later(60))).toBe(0); // the cap: two per quote
  expect(await s.admin.dal.find('audit_log', { action: 'client.followup_drafted' })).toHaveLength(2);
  expect((await getClient(s.employee, c.clientId)).stage).toBe('Quoted'); // a follow-up never moves the client
});

test('no follow-up once the client has written or moved on from Quoted, or while the quote still waits for "Do it"', async () => {
  const s = await setup();
  const wrote = await quoted(s, 'Writer', 'w@client.test');
  const moved = await quoted(s, 'Mover', 'm@client.test');
  const fresh = await createClient(s.employee, 'Fresh', { email: 'f@client.test' });
  await prepareQuote(s.employee, quoter, fresh.threadId, 'quote 10 item-one at 20%'); // a preview nobody pressed yet
  await setClientStage(s.employee, moved.clientId, 'Confirmed');
  await new Promise((r) => setTimeout(r, 20));
  await intakeClientMail(s.admin.dal, jevClient, { documentId: randomUUID(), own: [], sender: 'w@client.test', subject: 'Re: quote' });
  expect(await sweepQuiet(s.admin.dal, later(14))).toBe(0);
  expect(wrote.clientId).not.toBe(moved.clientId);
});

test('mail from before the quote was approved does not count as a reply; only mail after it does', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Early', { email: 'e@client.test' });
  await intakeClientMail(s.admin.dal, jevClient, { documentId: randomUUID(), own: [], sender: 'e@client.test', subject: 'Hello' }); // before any quote
  await new Promise((r) => setTimeout(r, 20));
  await prepareQuote(s.employee, quoter, c.threadId, 'quote 10 item-one at 20%');
  await doIt(s.employee, c.threadId, (await lastCard(s, c.threadId)).approval_id!);
  expect(await sweepQuiet(s.admin.dal, later(14))).toBe(1);
});

// --- Phase 2: mail from a client leaves a draft waiting -------------------------------------------------------------------------------
const jevMail = (needs: string): Jev => allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const crit = Object.keys((qs.q as { criteria: object }).criteria);
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: crit.includes('enquiry') ? needs : 'client', confidence: 0.95 } } };
} } });
const mail = (text: string, sender = 'buyer@acme.test') => ({ documentId: randomUUID(), own: [], sender, senderName: 'Acme', subject: 'Question', text });

test('a client mail that needs an answer leaves a reply draft with one button; nothing is sent', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'buyer@acme.test' });
  await intakeClientMail(s.admin.dal, jevMail('reply'), mail('When will my order arrive?'), { writer, quoter });
  const card = await lastCard(s, c.threadId);
  expect(card.content).toContain('wrote in. Here is a reply, not done yet');
  expect(card.content).toContain('We will come back to you on the delivery date');
  expect(card.approval_id).toBeTruthy();
  expect(await s.admin.dal.find('audit_log', { action: 'client.reply_drafted' })).toHaveLength(1);
  await doIt(s.employee, c.threadId, card.approval_id!);
  expect((await lastCard(s, c.threadId)).content).toContain('nothing was sent'); // "Do it" approves; sending is off
  expect(await s.admin.dal.find('audit_log', { action: 'client.message_sent' })).toHaveLength(0);
});

test('an enquiry for prices leaves a quote preview waiting, made by the same price rules', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'buyer@acme.test' });
  await intakeClientMail(s.admin.dal, jevMail('enquiry'), mail('Hello, please quote 500 item-one'), { writer, quoter });
  const msgs = (await messages(s.employee, c.threadId)).map((m) => m.content);
  expect(msgs.some((m) => m.includes('This email asks for prices'))).toBe(true);
  const preview = await lastCard(s, c.threadId);
  expect(preview.content).toContain('500 × item-one at 12 USD per kg');
  expect(preview.approval_id).toBeTruthy();
  expect((await s.admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('draft'); // not done until the button
  await intakeClientMail(s.admin.dal, jevMail('enquiry'), mail('and 20 item-two please'), { writer, quoter }); // nothing on record for it
  expect((await lastCard(s, c.threadId)).content).toMatch(/could not tell what to quote/i);
});

test('nothing is drafted when nothing is needed, when Jev is down, when there is no writer, or once the daily ceiling is reached', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'buyer@acme.test' });
  const jevDown: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };
  const base = (await messages(s.employee, c.threadId)).length;
  await intakeClientMail(s.admin.dal, jevMail('none'), mail('Thanks!'), { writer, quoter });
  await intakeClientMail(s.admin.dal, jevDown, mail('When will it arrive?'), { writer, quoter });
  await intakeClientMail(s.admin.dal, jevMail('reply'), mail('When will it arrive?')); // no writer connected
  const added = (await messages(s.employee, c.threadId)).slice(base);
  expect(added.every((m) => m.content.startsWith('New email from'))).toBe(true); // only the mail itself was placed
  await setDailyLimit(s.admin, 1);
  await intakeClientMail(s.admin.dal, jevMail('reply'), mail('Question one?'), { writer, quoter });
  expect(await s.admin.dal.find('audit_log', { action: 'client.reply_drafted' })).toHaveLength(1);
  await intakeClientMail(s.admin.dal, jevMail('reply'), mail('Question two?'), { writer, quoter }); // over the ceiling now
  expect(await s.admin.dal.find('audit_log', { action: 'client.reply_drafted' })).toHaveLength(1);
});

// --- the person's own version is what goes out, and what the helpers learn from ---------------------------------------------------------------------
import { draftText, notThis } from '../chat/session.ts';
import { recentLessons } from '../agents/lessons.ts';

test('"Do it with my changes" approves the person\'s text, keeps the original, and becomes a lesson; "Not this" can carry a reason', async () => {
  const s = await setup();
  const c = await quoted(s);
  await sweepQuiet(s.admin.dal, later(14));
  const card = await lastCard(s, c.threadId);
  const original = card.content.split('\n\n')[1];
  expect(original).toContain('Dear Acme');
  await doIt(s.employee, c.threadId, card.approval_id!, undefined, { text: 'Hi Acme, just checking in on the quote. Shall we go ahead?', reason: 'too formal' });
  const said = (await lastCard(s, c.threadId)).content;
  expect(said).toContain('Hi Acme, just checking in on the quote.'); // the text to send is theirs
  expect(said).not.toContain('Dear Acme');
  const [ap] = await s.admin.dal.find<{ status: string; edited_after: { text: string }; proposal: { after: { text: string } }; reason: string }>('approvals', { id: card.approval_id! });
  expect(ap.status).toBe('approved');
  expect(ap.edited_after.text).toContain('Hi Acme');
  expect(ap.proposal.after.text).toContain('Dear Acme'); // the original proposal is kept
  expect(ap.reason).toBe('too formal');
  expect((await recentLessons(s.admin.dal)).some((l) => l.kind === 'edited' && l.step === 'message_review' && l.reason === 'too formal')).toBe(true);
  // an unchanged text is a plain approval; a quote cannot be changed this way
  const d = await quoted(s, 'Beta', 'b@beta.test');
  await sweepQuiet(s.admin.dal, later(14));
  const card2 = await lastCard(s, d.threadId);
  await doIt(s.employee, d.threadId, card2.approval_id!, undefined, { text: (await draftText(s.employee, d.threadId, card2.approval_id!))! });
  expect((await s.admin.dal.find<{ edited_after: unknown }>('approvals', { id: card2.approval_id! }))[0].edited_after).toBeNull();
  // "Not this" with a reason
  const e = await quoted(s, 'Gamma', 'g@gamma.test');
  await sweepQuiet(s.admin.dal, later(14));
  const card3 = await lastCard(s, e.threadId);
  await notThis(s.employee, e.threadId, card3.approval_id!, 'they already answered by phone');
  expect((await s.admin.dal.find<{ status: string; reason: string }>('approvals', { id: card3.approval_id! }))[0]).toMatchObject({ status: 'rejected', reason: 'they already answered by phone' });
});
