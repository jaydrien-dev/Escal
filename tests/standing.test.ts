import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { READABLE, alertsFor, registerLoop, runLoops, type AlertRow } from '../agents/loops.ts';
import { STANDING } from '../agents/standing.ts';
import { connectMailbox } from '../integrations/mailbox.ts';
import { startTask } from '../agents/team.ts';
import { appDb, org } from './helpers.ts';

// The helpers' real standing checks. Each is run by one helper, reads only what it declared, and puts an alert in the Inbox with a record behind it.
// None uses the model, none sends or approves or changes anything: the toolbox has no way to.

const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex') };
const later = (days: number) => new Date(Date.now() + days * 86_400_000);
async function setup() {
  const db = await appDb(); const { actor: a } = await org(db);
  const offs = STANDING.map(registerLoop);
  return { db, a, done: () => offs.forEach((o) => o()) };
}
const ofLoop = async (a: Awaited<ReturnType<typeof setup>>['a'], id: string) => (await a.dal.find<AlertRow>('loop_alerts', { loop: id }));
const say = (a: Awaited<ReturnType<typeof setup>>['a'], threadId: string, role: 'user' | 'agent', content: string, author: string | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author, content, thread_id: threadId, agent: role === 'agent' ? 'sales' : null });

test('what the standing checks are: nine, none uses the model, none reads memory or documents, and the helpers with nothing standing say so', () => {
  expect(STANDING.map((l) => l.id)).toEqual(['unanswered_mail', 'quiet_clients', 'price_ends', 'mailbox_health', 'overdue_actions', 'failed_jobs', 'suggest_quotes', 'reorders', 'unconfirmed_posts', 'deadlines_due', 'calendar_health']);
  expect(STANDING.every((l) => !l.usesModel)).toBe(true);
  expect(STANDING.flatMap((l) => l.reads).every((t) => t in READABLE)).toBe(true);
  expect(STANDING.flatMap((l) => l.reads)).not.toContain('memory_items');
  expect(STANDING.flatMap((l) => l.reads)).not.toContain('source_documents');
  expect(new Set(STANDING.map((l) => l.agent))).toEqual(new Set(['sales', 'admin', 'secretary', 'marketing', 'accounting']));
  expect(STANDING.every((l) => l.goal && l.title)).toBe(true);
});

test('Sales: a client email with no reply after two business days raises one alert linking to the chat; an answered one, an early one, and a client who is Lost do not', async () => {
  const s = await setup();
  try {
    const ann = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
    const bob = await createClient(s.a, 'Bob Tan', { email: 'bob@client.example.test' });
    const lost = await createClient(s.a, 'Cy Ong', { email: 'cy@client.example.test' });
    for (const [c, subject] of [[ann, 'Re: Your quote'], [bob, 'Delivery date'], [lost, 'Hello']] as const) await say(s.a, c.threadId, 'user', `New email from X <x@client.example.test>\nSubject: ${subject}\n\nHi`);
    await say(s.a, bob.threadId, 'agent', 'We will check and come back.'); // answered
    await s.a.dal.update('counterparties', { stage: 'Lost' }, { id: lost.clientId });
    expect(await runLoops(s.a.dal, null, later(0))).toBe(0); // same day: too early
    await runLoops(s.a.dal, null, later(10));
    const rows = await ofLoop(s.a, 'unanswered_mail');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agent: 'sales', source: `counterparty:${ann.clientId}`, link: `/chat/t/${ann.threadId}`, urgent: true, status: 'open' });
    expect(rows[0].summary).toContain('Ann Lee wrote');
    expect(rows[0].reason).toContain('Re: Your quote');
    await runLoops(s.a.dal, null, later(20));
    expect(await ofLoop(s.a, 'unanswered_mail')).toHaveLength(1); // once
  } finally { s.done(); }
});

test('Sales: a live client with no message for a business week is flagged; one at Quoted (the quote chaser has it) and one whose last message is their own email (the unanswered check has it) are not', async () => {
  const s = await setup();
  try {
    const waiting = await createClient(s.a, 'Dee Lim', { email: 'dee@client.example.test' });
    const quoted = await createClient(s.a, 'Eve Koh', { email: 'eve@client.example.test' });
    const mailed = await createClient(s.a, 'Fay Yap', { email: 'fay@client.example.test' });
    await s.a.dal.update('counterparties', { stage: 'Waiting' }, { id: waiting.clientId });
    await s.a.dal.update('counterparties', { stage: 'Quoted' }, { id: quoted.clientId });
    await s.a.dal.update('counterparties', { stage: 'Waiting' }, { id: mailed.clientId });
    await say(s.a, waiting.threadId, 'agent', 'I sent the details.');
    await say(s.a, quoted.threadId, 'agent', 'Quote ready.');
    await say(s.a, mailed.threadId, 'user', 'New email from Fay <fay@client.example.test>\nSubject: Hi\n\nHello');
    await runLoops(s.a.dal, null, later(10));
    const rows = await ofLoop(s.a, 'quiet_clients');
    expect(rows.map((r) => r.summary)).toEqual([expect.stringContaining('Dee Lim has been at Waiting')]);
    expect(rows[0].source).toBe(`counterparty:${waiting.clientId}`);
    expect((await messages(s.a, waiting.threadId)).length).toBe(1); // the check wrote nothing into the chat
  } finally { s.done(); }
});

test('Admin: a price ending within a week with nothing newer behind it is flagged; one already covered by a later price, one far off and one already ended are not', async () => {
  const s = await setup();
  try {
    const sup = randomUUID(); await s.a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
    const iso = (d: number) => later(d).toISOString().slice(0, 10);
    const price = (item: string, to: string | null, from: string | null = null) => s.a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item, value: 4.2, currency: 'USD', unit: 'unit', valid_from: from, valid_to: to, source_reference: 'source_document:x#line-1' });
    await price('WIDGET-A', iso(3));
    await price('WIDGET-B', iso(3)); await price('WIDGET-B', null, iso(4)); // covered
    await price('WIDGET-C', iso(40)); // far off
    await price('WIDGET-D', iso(-3)); // already ended
    await runLoops(s.a.dal, null, new Date());
    const rows = await ofLoop(s.a, 'price_ends');
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toContain("Supplier Alpha's price for WIDGET-A");
    expect(rows[0].source).toMatch(/^price:/);
    expect(rows[0].reason).toContain('Ask for a fresh price list');
    expect(rows[0].draft).toContain('Hello Supplier Alpha,'); // a note to send, never sent for them
    expect(rows[0].draft).toContain('send your updated price list');
  } finally { s.done(); }
});

test('Admin: a mailbox that could not be read is flagged as urgent with the reason; a healthy one is not', async () => {
  const s = await setup();
  try {
    const bad = await connectMailbox(s.a, { host: 'mail.example.test', username: 'me@mail.example.test', password: 'pw-123456' }, ENV);
    await connectMailbox(s.a, { host: 'mail.example.test', username: 'ok@mail.example.test', password: 'pw-123456' }, ENV);
    await s.a.dal.update('mailboxes', { last_error: 'Login failed: the password was refused.' }, { connection_id: bad });
    await runLoops(s.a.dal, null, new Date());
    const rows = await ofLoop(s.a, 'mailbox_health');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agent: 'admin', source: `mailbox:${bad}`, urgent: true, link: '/organisation/settings' });
    expect(rows[0].reason).toContain('password was refused');
  } finally { s.done(); }
});

test('Secretary: an open meeting action item past its date is flagged; one not yet due, one done, and one with no date are not', async () => {
  const s = await setup();
  try {
    const item = (task: string, due: string | null, status = 'open') => s.a.dal.insert('meeting_actions', { id: randomUUID(), document_id: randomUUID(), task, due_on: due, source_lines: 'lines 4-6', status });
    await item('Send the revised quote', later(-3).toISOString().slice(0, 10));
    await item('Book the venue', later(5).toISOString().slice(0, 10));
    await item('Old and done', later(-9).toISOString().slice(0, 10), 'done');
    await item('No date yet', null);
    await runLoops(s.a.dal, null, new Date());
    const rows = await ofLoop(s.a, 'overdue_actions');
    expect(rows.map((r) => r.summary)).toEqual(['Overdue: Send the revised quote']);
    expect(rows[0]).toMatchObject({ agent: 'secretary' });
    expect(rows[0].source).toMatch(/^meeting_action:/);
  } finally { s.done(); }
});

test('Admin: a helper job that failed recently is flagged; one that worked, and one handed over inside another job, are not', async () => {
  const s = await setup();
  try {
    const failed = await startTask(s.a, 'research', 'Look up the supplier website and report what it says.');
    const worked = await startTask(s.a, 'research', 'Another job.');
    const child = await startTask(s.a, 'research', 'A piece of a bigger job.', { parentId: worked });
    await s.a.dal.update('agent_tasks', { status: 'failed' }, { id: failed });
    await s.a.dal.update('agent_tasks', { status: 'done' }, { id: worked });
    await s.a.dal.update('agent_tasks', { status: 'failed' }, { id: child });
    await runLoops(s.a.dal, null, new Date());
    const rows = await ofLoop(s.a, 'failed_jobs');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agent: 'admin', source: `agent_task:${failed}` });
    expect(rows[0].reason).toContain('Nothing was changed');
  } finally { s.done(); }
});

test('the standing checks only add alerts: nothing was sent, approved or changed, and the Inbox lists them for everyone in the organisation', async () => {
  const s = await setup();
  try {
    const ann = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
    await say(s.a, ann.threadId, 'user', 'New email from Ann <ann@client.example.test>\nSubject: Hi\n\nHello');
    const before = { approvals: (await s.a.dal.find('approvals')).length, quotes: (await s.a.dal.find('quotes')).length, stage: (await s.a.dal.find<{ stage: string | null }>('counterparties', { id: ann.clientId }))[0].stage, msgs: (await messages(s.a, ann.threadId)).length };
    await runLoops(s.a.dal, null, later(10));
    expect((await alertsFor(s.a, later(10))).length).toBeGreaterThan(0);
    expect({ approvals: (await s.a.dal.find('approvals')).length, quotes: (await s.a.dal.find('quotes')).length, stage: (await s.a.dal.find<{ stage: string | null }>('counterparties', { id: ann.clientId }))[0].stage, msgs: (await messages(s.a, ann.threadId)).length }).toEqual(before);
    expect(await s.a.dal.find('audit_log', { action: 'mailbox.sent' })).toHaveLength(0);
  } finally { s.done(); }
});


test('Sales: a client who usually reorders is flagged once they are as late as their usual gap, with their chat opened on "same as last time"; too early, too late, too little history, or already being quoted are not', async () => {
  const s = await setup();
  try {
    const { draftQuote, } = await import('../agents/sales.ts');
    const { approve } = await import('../approvals/approvals.ts');
    const { releaseQuote } = await import('../agents/sales.ts');
    const sup = randomUUID(), price = randomUUID();
    await s.a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
    await s.a.dal.insert('prices', { id: price, counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
    const DAY = 86_400_000;
    const order = async (clientId: string, daysAgo: number) => {
      const r = await draftQuote(s.a, { clientId, lines: [{ item: 'item-one', priceId: price, quantity: 1, sell: 12 }] });
      if (r.status !== 'drafted') throw new Error('quote not made');
      await approve(s.a, r.approvalId, undefined, new Date(Date.now() - daysAgo * DAY)); // the day it was approved
      await releaseQuote(s.a, r.quoteId);
    };
    const reg = await createClient(s.a, 'Regular Co', { email: 'r@client.example.test' });
    const few = await createClient(s.a, 'Twice Co', { email: 't@client.example.test' });
    const busy = await createClient(s.a, 'Busy Co', { email: 'b@client.example.test' });
    for (const d of [70, 40, 10]) { await order(reg.clientId, d); await order(busy.clientId, d); } // every 30 days, last 10 days ago
    for (const d of [70, 10]) await order(few.clientId, d);
    await s.a.dal.insert('quotes', { id: randomUUID(), client_id: busy.clientId, items: [], margin: null }); // a new quote is already being made for Busy Co
    await runLoops(s.a.dal, null, later(0));
    expect(await ofLoop(s.a, 'reorders')).toHaveLength(0); // 10 days since the last: not due
    await runLoops(s.a.dal, null, later(25)); // 35 days since the last: as late as their usual 30
    const rows = await ofLoop(s.a, 'reorders');
    expect(rows).toHaveLength(1); // Twice Co has too little history, Busy Co is being quoted
    expect(rows[0]).toMatchObject({ agent: 'sales', source: `counterparty:${reg.clientId}`, status: 'open' });
    expect(rows[0].link).toBe(`/chat/t/${reg.threadId}?say=same%20as%20last%20time`);
    expect(rows[0].summary).toContain('Regular Co usually reorders about every 30 days; the last was 35 days ago');
    await s.a.dal.update('loop_alerts', { status: 'done' }, { id: rows[0].id });
    const dismissed = (await ofLoop(s.a, 'reorders')).length;
    await runLoops(s.a.dal, null, later(120)); // 130 days since: far past their usual gap, they have probably moved on
    expect((await ofLoop(s.a, 'reorders')).length).toBe(dismissed);
  } finally { s.done(); }
});
