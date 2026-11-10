import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { sessions, send, thread } from '../chat/chat.ts';
import { createClient, DEFAULT_STAGES, getClient, setClientStage, setStages, shareClient, stageList } from '../chat/clients.ts';
import { addMember, appDb, org } from './helpers.ts';

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  return { db, admin, employee, empId: emp.profileId };
}

test('a client gets its own chat with a stage, listed apart from other chats and shown with its stage', async () => {
  const { admin } = await setup();
  const { clientId, threadId } = await createClient(admin, '  Acme   Trading ');
  expect((await getClient(admin, clientId)).name).toBe('Acme Trading');
  expect((await thread(admin, threadId)).client_id).toBe(clientId);
  const list = await sessions(admin);
  expect(list).toHaveLength(1); // listed even though nothing was said yet
  expect(list[0].client).toEqual({ id: clientId, stage: DEFAULT_STAGES[0] });
  await expect(createClient(admin, 'acme trading')).rejects.toThrow(/already/);
});

test('stages move only to a name in the list, and every move is audited', async () => {
  const { admin } = await setup();
  const { clientId } = await createClient(admin, 'Beta');
  await setClientStage(admin, clientId, 'Quoted');
  expect((await getClient(admin, clientId)).stage).toBe('Quoted');
  await expect(setClientStage(admin, clientId, 'Teleported')).rejects.toThrow(/from the list/);
  const log = (await admin.dal.find<{ action: string; before: { stage: string }; after: { stage: string; by: string } }>('audit_log')).filter((x) => x.action === 'client.stage_changed');
  expect(log).toHaveLength(1);
  expect(log[0].before.stage).toBe('Received');
  expect(log[0].after).toEqual({ stage: 'Quoted', by: 'person' });
});

test('the stage list is one list for the business, set by an admin', async () => {
  const { admin, employee } = await setup();
  await setStages(admin, ['Enquiry', 'Paid up']);
  expect(await stageList(admin)).toEqual(['Enquiry', 'Paid up']);
  const { clientId } = await createClient(admin, 'Gamma');
  expect((await getClient(admin, clientId)).stage).toBe('Enquiry');
  await expect(setStages(employee, ['x'])).rejects.toThrow();
  await expect(setStages(admin, ['A', 'a'])).rejects.toThrow(/own name/);
  await expect(setStages(admin, [])).rejects.toThrow(/at least one/);
});

test('an employee sees only the clients they opened or were shown, in the list, by id and in messages', async () => {
  const { admin, employee, empId } = await setup();
  const hidden = await createClient(admin, 'Hidden Client');
  const mine = await createClient(employee, 'My Client');
  // the employee cannot read, write to, or change the one they were not given
  expect((await sessions(employee)).map((s) => s.title)).toEqual(['My Client']);
  await expect(thread(employee, hidden.threadId)).rejects.toThrow(/does not exist/);
  await expect(getClient(employee, hidden.clientId)).rejects.toThrow(/does not exist/);
  await expect(setClientStage(employee, hidden.clientId, 'Quoted')).rejects.toThrow();
  await expect(send(employee, undefined as never, 'hello', hidden.threadId)).rejects.toThrow(/does not exist/);
  // the admin sees both, can share the hidden one, and only an admin can
  expect((await sessions(admin)).map((s) => s.title).sort()).toEqual(['Hidden Client', 'My Client']);
  await expect(shareClient(employee, mine.clientId, empId)).rejects.toThrow();
  await shareClient(admin, hidden.clientId, empId);
  expect((await sessions(employee)).map((s) => s.title).sort()).toEqual(['Hidden Client', 'My Client']);
  await setClientStage(employee, hidden.clientId, 'Quoted');
});

test('one organisation cannot see another one\'s clients', async () => {
  const { admin } = await setup();
  const other = await org(admin.dal.db as never, 'other@x.test');
  const theirs = await createClient(other.actor, 'Theirs');
  await expect(getClient(admin, theirs.clientId)).rejects.toThrow(/does not exist/);
  expect(await sessions(admin)).toEqual([]);
});


// --- small jobs, notes only a session reads, and say it / preview it / do it -------------------------------------------------------
import { randomUUID } from 'node:crypto';
import { agentChat } from '../agents/chat.ts';
import { messages, type ChatDeps } from '../chat/chat.ts';
import { addJob, addNote, doIt, finishJob, listJobs, listNotes, notThis, waitingApprovals, type QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { listCurrent, listItems } from '../memory/memory.ts';
import { allowPrivacy } from './helpers.ts';

const jevGeneral: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }; } } });
const jevQuote: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'quote', confidence: 0.95 } } }; } } });
const jevDown: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };

test('small jobs belong to a session: added, finished, audited, and hidden from someone who cannot see the client', async () => {
  const { admin, employee } = await setup();
  const c = await createClient(admin, 'Gamma');
  await addJob(admin, c.threadId, '  Book the truck  ');
  const [job] = await listJobs(admin, c.threadId);
  expect(job).toMatchObject({ title: 'Book the truck', status: 'open' });
  await expect(listJobs(employee, c.threadId)).rejects.toThrow(/does not exist/);
  await expect(addJob(employee, c.threadId, 'x')).rejects.toThrow(/does not exist/);
  await finishJob(admin, c.threadId, job.id);
  expect((await listJobs(admin, c.threadId))[0].status).toBe('done');
  await expect(finishJob(admin, c.threadId, job.id)).rejects.toThrow(/not open/);
  const acts = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts).toEqual(expect.arrayContaining(['session_job.added', 'session_job.done']));
});

test('a note is read only in its own session: not in business memory, not in another client session, and it reaches the helper in its own', async () => {
  const { admin } = await setup();
  const a = await createClient(admin, 'Acme');
  const b = await createClient(admin, 'Beta');
  expect((await addNote(admin, jevGeneral, a.threadId, 'Wants delivery before Friday')).status).toBe('current');
  expect((await listNotes(admin, a.threadId)).map((n) => n.value)).toEqual(['Wants delivery before Friday']);
  expect(await listNotes(admin, b.threadId)).toEqual([]);
  expect((await listCurrent(admin, { type: 'observation' })).length).toBe(0); // not business memory
  expect((await listItems(admin, {}, 'all')).filter((i) => i.thread_id === a.threadId)).toHaveLength(1);
  const seen: string[] = [];
  const writer = { model: 'm', promptVersion: 'p', async write(_i: string, input: string) { seen.push(input); return 'ok'; } };
  await agentChat(admin, 'sales', 'What does this client want?', writer, [], undefined, a.threadId);
  await agentChat(admin, 'sales', 'What does this client want?', writer, [], undefined, b.threadId);
  expect(seen[0]).toContain('Wants delivery before Friday');
  expect(seen[1]).not.toContain('Wants delivery before Friday');
});

async function priced(admin: Awaited<ReturnType<typeof setup>>['admin'], rows: { item: string; cost: number }[]) {
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Mill', terms: {} });
  for (const r of rows) await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: r.item, value: r.cost, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
}
const quoter: QuoteParser = async (text, items) => {
  const item = items.find((i) => text.toLowerCase().includes(i.toLowerCase()));
  const q = text.match(/(\d+)\s/);
  const m = text.match(/(\d+)%/);
  return item ? { lines: [{ item, quantity: q ? Number(q[1]) : undefined, markup: m ? Number(m[1]) / 100 : undefined }] } : { lines: [] };
};
const dep = (jev: Jev) => ({ jev, quoter, drafter: undefined as never, writer: undefined as never }) as ChatDeps;

test('say it, preview it, do it: the employee asks for a quote, sees exactly what it is, and one button approves it and moves the client', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const mine = await createClient(employee, 'Mine');
  await send(employee, dep(jevQuote), 'ok quote him 500 cotton at 12% over cost', mine.threadId);
  const preview = (await messages(employee, mine.threadId)).at(-1)!;
  expect(preview.content).toContain('500 × cotton at 11.2 USD per kg');
  expect(preview.content).toContain('Total 5,600 USD');
  expect(preview.content).toContain('not done yet');
  expect(preview.approval_id).toBeTruthy();
  expect([...(await waitingApprovals(employee, mine.threadId))]).toEqual([preview.approval_id]);
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('draft'); // nothing happened yet
  expect((await getClient(employee, mine.clientId)).stage).toBe('Received');

  await doIt(employee, mine.threadId, preview.approval_id!); // the employee, no admin
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('approved');
  expect((await getClient(employee, mine.clientId)).stage).toBe('Quoted');
  expect((await messages(employee, mine.threadId)).at(-1)!.content).toContain('nothing was sent'); // sending is off: said plainly
  expect((await waitingApprovals(employee, mine.threadId)).size).toBe(0);
  await expect(doIt(employee, mine.threadId, preview.approval_id!)).rejects.toThrow(/already been dealt with/);
  const acts = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts).toEqual(expect.arrayContaining(['quote.drafted', 'approval.approved', 'quote.approved', 'client.stage_changed']));
});

test('the admin can watch over and decide an employee quote; someone who does not handle the client cannot; Not this changes nothing', async () => {
  const { db, admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const other = await authenticate(db, (await addMember(db, admin, 'o@x.test', 'employee')).token);
  const mine = await createClient(employee, 'Mine');
  await send(employee, dep(jevQuote), 'quote him 10 cotton at 20%', mine.threadId);
  const id = (await messages(admin, mine.threadId)).at(-1)!.approval_id!; // the admin sees the same chat
  await expect(doIt(other, mine.threadId, id)).rejects.toThrow(/does not exist/);
  await notThis(employee, mine.threadId, id);
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('draft');
  expect((await getClient(admin, mine.clientId)).stage).toBe('Received');
  await send(employee, dep(jevQuote), 'quote him 10 cotton at 20%', mine.threadId);
  await doIt(admin, mine.threadId, (await messages(admin, mine.threadId)).at(-1)!.approval_id!);
  expect((await getClient(admin, mine.clientId)).stage).toBe('Quoted');
});

test('a quote is never guessed: no price, two prices, no markup, or an unsure Jev each stop with a plain reason and no card', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }, { item: 'silk', cost: 30 }, { item: 'silk', cost: 31 }]);
  const mine = await createClient(employee, 'Mine');
  const last = async () => (await messages(employee, mine.threadId)).at(-1)!;
  await send(employee, dep(jevQuote), 'quote him 5 wool at 10%', mine.threadId);
  expect((await last()).content).toContain('could not tell what to quote'); // wool is not an item on record
  await send(employee, dep(jevQuote), 'quote him 5 silk at 10%', mine.threadId);
  expect((await last()).content).toContain('more than one price on record for silk');
  await send(employee, dep(jevQuote), 'quote him 5 cotton', mine.threadId);
  expect((await last()).content).toContain('say the price to quote or how much over cost');
  expect((await last()).approval_id).toBeNull();
  expect(await admin.dal.find('quotes')).toEqual([]);
  expect(await admin.dal.find('approvals')).toEqual([]);
  // Jev down: not guessed as a quote; the message goes the usual way (here: asked to say more)
  await send(employee, dep(jevDown), 'quote him 5 cotton at 10%', mine.threadId);
  expect((await last()).content).toContain('not sure');
  expect(await admin.dal.find('quotes')).toEqual([]);
});

// --- the other previews, naming a supplier, sharing a note, taking access away, and the owner view ---------------------------------
import { promoteNote } from '../chat/session.ts';
import { unshareClient } from '../chat/clients.ts';
import { ownerHtml, ownerView } from '../web/owner.ts';

const jevAction: Jev = allowPrivacy({ threshold: 0.7, client: { async call(state) {
  const r = String((state as { request?: string }).request ?? '');
  const label = /confirm/i.test(r) ? 'confirm' : /remind|chase/i.test(r) ? 'remind' : /job|to-?do/i.test(r) ? 'job' : /quote/i.test(r) ? 'quote' : 'other';
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: label, confidence: 0.95 } } };
} } });

test('an order confirmation and a payment reminder are written from the approved quote, previewed, and need the button; with no approved quote they say so', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const mine = await createClient(employee, 'Mine');
  const last = async () => (await messages(employee, mine.threadId)).at(-1)!;
  await send(employee, dep(jevAction), 'write the confirmation', mine.threadId);
  expect((await last()).content).toContain('no approved quote');
  expect((await last()).approval_id).toBeNull();

  await send(employee, dep(jevAction), 'quote him 100 cotton at 20%', mine.threadId);
  await doIt(employee, mine.threadId, (await last()).approval_id!);
  await send(employee, dep(jevAction), 'ok write the order confirmation', mine.threadId);
  const conf = await last();
  expect(conf.content).toContain('100 × cotton at 12 USD per kg');
  expect(conf.content).toContain('Total: 1,200 USD');
  expect(conf.content).toContain('not done yet');
  expect((await getClient(employee, mine.clientId)).stage).toBe('Quoted'); // nothing moved yet
  await doIt(employee, mine.threadId, conf.approval_id!);
  expect((await getClient(employee, mine.clientId)).stage).toBe('Confirmed');
  expect((await last()).content).toContain('Here is the text to send yourself');

  await send(employee, dep(jevAction), 'send him a payment reminder', mine.threadId);
  const rem = await last();
  expect(rem.content).toContain('payment of 1,200 USD');
  expect(rem.content).toContain('still outstanding');
  await notThis(employee, mine.threadId, rem.approval_id!);
  expect((await getClient(employee, mine.clientId)).stage).toBe('Confirmed'); // a reminder never moves the client
  // the message is the client's: a stranger cannot decide it
  const acts = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts.filter((x) => x === 'agent.output').length).toBeGreaterThanOrEqual(3);
});

test('a job can be added by saying so; two prices need the supplier named, and naming one picks it', async () => {
  const { admin, employee } = await setup();
  const sup2 = randomUUID();
  await admin.dal.insert('counterparties', { id: sup2, type: 'supplier', name: 'Loom', terms: {} });
  await priced(admin, [{ item: 'silk', cost: 30 }]);
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup2, item: 'silk', value: 25, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#2' });
  const mine = await createClient(employee, 'Mine');
  const last = async () => (await messages(employee, mine.threadId)).at(-1)!;
  await send(employee, dep(jevAction), 'quote him 10 silk at 10%', mine.threadId);
  expect((await last()).content).toContain('Say which supplier');
  await send(employee, dep(jevAction), 'quote him 10 silk at 10% from Loom', mine.threadId);
  expect((await last()).content).toContain('10 × silk at 27.5 USD per kg'); // 25 + 10%
  await send(employee, dep(jevAction), 'add a job to book the truck', mine.threadId);
  expect((await listJobs(employee, mine.threadId)).map((j) => j.title)).toEqual(['book the truck']);
});

test('a session note can be shared with the business as a proposal; access can be taken away and is recorded', async () => {
  const { db, admin, employee, empId } = await setup();
  const mine = await createClient(employee, 'Mine');
  await addNote(employee, jevGeneral, mine.threadId, 'Prefers morning deliveries');
  const [note] = await listNotes(employee, mine.threadId);
  expect((await listCurrent(admin, { type: 'observation' })).length).toBe(0);
  const r = await promoteNote(employee, jevGeneral, mine.threadId, note.id);
  expect(r.status).toBe('proposed'); // the usual approval, not automatic
  expect((await admin.dal.find<{ kind: string }>('inbox_items')).some((i) => i.kind === 'memory_approval')).toBe(true);
  expect(await listNotes(employee, mine.threadId)).toHaveLength(1); // still in the session
  await expect(promoteNote(employee, jevGeneral, mine.threadId, randomUUID())).rejects.toThrow(/not in this session/);

  await expect(unshareClient(employee, mine.clientId, empId)).rejects.toThrow();
  await unshareClient(admin, mine.clientId, empId);
  await expect(getClient(employee, mine.clientId)).rejects.toThrow(/does not exist/);
  expect((await sessions(employee))).toEqual([]);
  expect((await sessions(admin)).map((s) => s.title)).toEqual(['Mine']); // an admin always sees it
  expect((await admin.dal.find<{ action: string }>('audit_log')).some((e) => e.action === 'client.access_ended')).toBe(true);
  void db;
});

test('the owner view: team-level figures from real records, no speed figure until enough clients have finished, admins only', async () => {
  const { admin, employee } = await setup();
  expect(await ownerView(employee)).toBeNull();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const a = await createClient(admin, 'Acme');
  await createClient(admin, 'Beta');
  await send(admin, dep(jevAction), 'quote him 10 cotton at 5%', a.threadId); // below a 10% threshold
  const { setMarginThreshold } = await import('../agents/sales.ts');
  await setMarginThreshold(admin, 0.1);
  await setClientStage(admin, a.clientId, 'Quoted');
  const v = (await ownerView(admin))!;
  expect(v.margin).toMatchObject({ quotes: 1, below: 1, threshold: 0.1 });
  expect(v.backlog.find((b) => b.stage === 'Received')!.n).toBe(1);
  expect(v.backlog.find((b) => b.stage === 'Quoted')!.n).toBe(1);
  expect(v.speed).toMatchObject({ closed: 0, enough: false, medianDays: null });
  const html = ownerHtml({ lang: 'en', path: '/inbox' }, v);
  expect(html).toContain('Not enough yet');
  expect(html).toContain('Nothing here is split by person');
  expect(html).not.toMatch(/undefined|\[object|NaN/);
  await setClientStage(admin, a.clientId, 'Closed');
  expect((await ownerView(admin))!.speed.closed).toBe(1); // counted, but still no figure
  expect((await ownerView(admin))!.speed.medianDays).toBeNull();
});

test('the Strategy chat in a client session also reads that session notes, and no other session', async () => {
  const { admin } = await setup();
  const a = await createClient(admin, 'Acme');
  const b = await createClient(admin, 'Beta');
  await addNote(admin, jevGeneral, a.threadId, 'Wants delivery before Friday');
  const seen: string[] = [];
  const writer = { model: 'm', promptVersion: 'p', async write(_i: string, input: string) { seen.push(input); return 'ok'; } };
  const { chat } = await import('../strategy/strategy.ts');
  await chat(admin, 'What should we do?', writer, false, a.threadId);
  await chat(admin, 'What should we do?', writer, false, b.threadId);
  expect(seen[0]).toContain('Wants delivery before Friday');
  expect(seen[1]).not.toContain('Wants delivery before Friday');
});

// --- mail from a client opens or joins a session; payments marked by hand; helpers start jobs from a chat -----------------------------
import { intakeClientMail } from '../chat/intake.ts';
import { checkPayment, listPayments, markPayment, postTaskResult, setPaymentsNeedCheck } from '../chat/session.ts';
import { newThread } from '../chat/chat.ts';
import type { Brain } from '../agents/llm.ts';
import { storage } from './fixtures.ts';

const jevMail = (clientFrom: string[]): Jev => allowPrivacy({ threshold: 0.7, client: { async call(state) {
  const s = String((state as { sender?: string }).sender ?? '');
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: clientFrom.includes(s) ? 'client' : 'other', confidence: 0.95 } } };
} } });

test('mail from a client opens a session everyone on the team can see; more mail from them joins it with no new decision; other senders and an unsure Jev open nothing', async () => {
  const { admin, employee } = await setup();
  const dal = admin.dal;
  const mail = { documentId: randomUUID(), own: ['shop@us.test'] };
  expect(await intakeClientMail(dal, jevMail(['ann@client.test']), { ...mail, sender: 'ann@client.test', senderName: 'Ann Lee', subject: 'Quote please' })).toBe('opened');
  const [client] = await dal.find<{ id: string; name: string; email: string; stage: string }>('counterparties', { type: 'client' });
  expect(client).toMatchObject({ name: 'Ann Lee', email: 'ann@client.test', stage: 'Received' });
  const list = await sessions(employee); // nobody opened it by hand, so the whole team sees it
  expect(list.map((s) => s.title)).toEqual(['Ann Lee']);
  const msgs = await messages(employee, list[0].id);
  expect(msgs[0].content).toContain('New email from Ann Lee <ann@client.test>');
  expect(msgs[0].content).toContain('Subject: Quote please');
  // a second mail from the same address joins the same session, and needs no decision at all
  expect(await intakeClientMail(dal, jevDown, { ...mail, sender: 'ANN@client.test', subject: 'Re: Quote please' })).toBe('joined');
  expect((await messages(employee, list[0].id)).length).toBe(2);
  expect(await dal.find('counterparties', { type: 'client' })).toHaveLength(1);
  // not a client, not sure, or our own address: nothing is opened
  expect(await intakeClientMail(dal, jevMail([]), { ...mail, sender: 'news@shop.test' })).toBe('left');
  expect(await intakeClientMail(dal, jevDown, { ...mail, sender: 'new@client.test' })).toBe('left');
  expect(await intakeClientMail(dal, jevMail(['shop@us.test']), { ...mail, sender: 'shop@us.test' })).toBe('left');
  expect(await intakeClientMail(dal, undefined, { ...mail, sender: 'new@client.test' })).toBe('left');
  expect(await dal.find('counterparties', { type: 'client' })).toHaveLength(1);
  const acts = (await dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts).toEqual(expect.arrayContaining(['client.opened_from_email', 'client.email_joined']));
});

test('a client opened by mail whose name is already taken is told apart by its address; a hand-made client is still possible', async () => {
  const { admin } = await setup();
  await createClient(admin, 'Ann Lee');
  await intakeClientMail(admin.dal, jevMail(['ann@other.test']), { documentId: randomUUID(), own: [], sender: 'ann@other.test', senderName: 'Ann Lee' });
  expect((await admin.dal.find<{ name: string }>('counterparties', { type: 'client' })).map((c) => c.name).sort()).toEqual(['Ann Lee', 'Ann Lee (ann@other.test)']);
});

test('payments are marked by hand: received moves the client to Paid; not received changes nothing; with the check on, an admin has to confirm first', async () => {
  const { admin, employee } = await setup();
  const c = await createClient(employee, 'Payer');
  const last = async () => (await messages(employee, c.threadId)).at(-1)!.content;
  await markPayment(employee, c.threadId, { received: false, note: 'He says Friday' });
  expect((await getClient(employee, c.clientId)).stage).toBe('Received');
  expect(await last()).toContain('has not come yet');
  await markPayment(employee, c.threadId, { received: true, amount: 1200, currency: 'usd' });
  expect((await getClient(employee, c.clientId)).stage).toBe('Paid');
  expect(await last()).toContain('the platform did not see it'); // said plainly: it is the team's word
  expect((await listPayments(employee, c.threadId)).map((p) => p.status)).toEqual(['not_received', 'received']);

  await setPaymentsNeedCheck(admin, true);
  await expect(setPaymentsNeedCheck(employee, false)).rejects.toThrow();
  const d = await createClient(employee, 'Checked');
  await markPayment(employee, d.threadId, { received: true, amount: 50 });
  expect((await getClient(employee, d.clientId)).stage).toBe('Received'); // not yet
  expect((await ownerView(admin))!.exceptions.some((x) => x.key === 'owner.exc.payments')).toBe(true);
  const [p] = await listPayments(employee, d.threadId);
  expect(p.status).toBe('awaiting_check');
  await expect(checkPayment(employee, d.threadId, p.id, true)).rejects.toThrow(); // only an admin
  await checkPayment(admin, d.threadId, p.id, true);
  expect((await getClient(admin, d.clientId)).stage).toBe('Paid');
  await expect(checkPayment(admin, d.threadId, p.id, true)).rejects.toThrow(/not waiting/);
  // an admin who does not confirm leaves the client where they are
  const e = await createClient(employee, 'Doubtful');
  await markPayment(employee, e.threadId, { received: true });
  await checkPayment(admin, e.threadId, (await listPayments(employee, e.threadId))[0].id, false);
  expect((await getClient(admin, e.clientId)).stage).toBe('Received');
  expect((await admin.dal.find<{ action: string }>('audit_log')).map((x) => x.action)).toEqual(expect.arrayContaining(['payment.marked', 'payment.confirmed', 'payment.not_confirmed']));
  // someone who cannot see the client cannot mark a payment on it
  const hidden = await createClient(admin, 'Hidden');
  await expect(markPayment(employee, hidden.threadId, { received: true })).rejects.toThrow(/does not exist/);
});

test('Sales, Marketing and Admin start a job when told to, in a client chat or any other; the result is posted back with its sources; a plain question is just answered', async () => {
  const { admin, employee } = await setup();
  const brain: Brain = async () => ({ content: '', toolCalls: [{ id: 't1', name: 'report', args: { summary: 'Found three options.' } }] });
  const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(state, qs) {
    const crit = Object.keys((qs.q as { criteria: object }).criteria);
    const text = String((state as { request?: string }).request ?? '');
    const choice = crit.includes('builder') ? (/caption|launch/.test(text) ? 'marketing' : /file|admin/.test(text) ? 'admin' : 'sales')
      : crit.includes('job') && crit.includes('chat') ? (/^go and|^please go/.test(text) ? 'job' : 'chat') : 'other';
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: 0.95 } } };
  } } });
  const writer = { model: 'm', promptVersion: 'p', async write() { return 'Just an answer.'; } };
  const deps = { jev, writer, drafter: undefined as never, team: { brain, st: storage(), jev } } as ChatDeps;
  const wait = async (tid: string, needle: string) => { for (let i = 0; i < 60; i++) { if ((await messages(admin, tid)).some((m) => m.content.includes(needle))) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

  const client = await createClient(employee, 'Jobber');
  await addNote(employee, jevGeneral, client.threadId, 'Likes cotton');
  const { send: sendMsg } = await import('../chat/chat.ts');
  await sendMsg(employee, { ...deps, quoter }, 'go and find out who else could supply cotton', client.threadId);
  // in a client chat the message first goes through the client actions: "other", then routed to Sales, then the job decision
  expect(await wait(client.threadId, 'Found three options.')).toBe(true);
  expect((await messages(admin, client.threadId)).some((m) => m.content.includes('I have started on it'))).toBe(true);
  const [task] = await admin.dal.find<{ agent: string; context: string | null; status: string; thread_id: string }>('agent_tasks');
  expect(task).toMatchObject({ agent: 'sales', status: 'done', thread_id: client.threadId });
  expect(task.context).toContain('Likes cotton'); // the client's notes go with the job

  // marketing, in a chat that is not about a client
  const free = await newThread(admin, { title: 'Ideas', agent: null });
  await sendMsg(admin, deps, 'go and draft three launch captions', free);
  expect(await wait(free, 'Found three options.')).toBe(true);
  expect((await admin.dal.find<{ agent: string }>('agent_tasks')).map((t) => t.agent).sort()).toEqual(['marketing', 'sales']);

  // a question is answered in the chat; no job is started
  const before = (await admin.dal.find('agent_tasks')).length;
  await sendMsg(admin, deps, 'how do we usually file invoices?', free);
  expect((await messages(admin, free)).at(-1)!.content).toBe('Just an answer.');
  expect((await admin.dal.find('agent_tasks')).length).toBe(before);
  void postTaskResult;
});

// --- sending, and quoting several clients at once ------------------------------------------------------------------------------------
import { setClientEmail } from '../chat/clients.ts';
import { bulkWaiting, doAll, sendingOn, setSending } from '../chat/session.ts';

const jevBulk: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const crit = Object.keys((qs.q as { criteria: object }).criteria);
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: crit.includes('quote_many') ? 'quote_many' : 'quote', confidence: 0.95 } } };
} } });

test('"Do it" emails the approved text only when an admin turned sending on, a server is set and the client has an address; otherwise it says nothing was sent; a failure is audited', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const mail: { to: string; subject: string; text: string }[] = [];
  const sender = { async send(m: { to: string; subject: string; text: string }) { mail.push(m); } };
  const quoteFor = async (id: { threadId: string }) => { await send(employee, dep(jevQuote), 'quote 500 cotton at 12%', id.threadId); return (await messages(employee, id.threadId)).at(-1)!.approval_id!; };
  const last = async (id: { threadId: string }) => (await messages(employee, id.threadId)).at(-1)!.content;

  const c = await createClient(employee, 'Sendable');
  await setClientEmail(employee, c.clientId, 'Buyer@Client.test');
  await expect(setClientEmail(employee, c.clientId, 'nope')).rejects.toThrow(/email address/);
  await doIt(employee, c.threadId, await quoteFor(c), sender); // sending is off by default
  expect(mail).toHaveLength(0);
  expect(await last(c)).toContain('nothing was sent');

  await expect(setSending(employee, true)).rejects.toThrow(); // only an admin
  await setSending(admin, true);
  expect(await sendingOn(employee)).toBe(true);
  const approval = await quoteFor(c);
  expect((await messages(employee, c.threadId)).at(-1)!.content).toContain('Sending is on');
  await doIt(employee, c.threadId, approval, sender);
  expect(mail).toHaveLength(1);
  expect(mail[0]).toMatchObject({ to: 'buyer@client.test', subject: 'Your quote' });
  expect(mail[0].text).toContain('500 × cotton at 11.2 USD per kg');
  expect(mail[0].text).toContain('Total: 5,600 USD');
  expect(mail[0].text).not.toMatch(/margin|cost/i); // what the client reads never shows what it cost us
  expect(await last(c)).toContain('Sent to buyer@client.test');

  // no address, no mail server, or a server that fails: approved, nothing sent, said plainly
  const noAddr = await createClient(employee, 'No Address');
  await doIt(employee, noAddr.threadId, await quoteFor(noAddr), sender);
  expect(await last(noAddr)).toContain('no email address');
  await doIt(employee, c.threadId, await quoteFor(c));
  expect(await last(c)).toContain('No mail server');
  const broken = { async send() { throw new Error('connect ECONNREFUSED'); } };
  await doIt(employee, c.threadId, await quoteFor(c), broken);
  expect(await last(c)).toContain('failed, so nothing was sent');
  expect(mail).toHaveLength(1);
  const acts = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts).toEqual(expect.arrayContaining(['client.message_sent', 'client.message_send_failed', 'client.email_set']));
});

test('a client can be moved back: a new quote brings them back from Confirmed or Waiting to Quoted, and a finished client stays put', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const c = await createClient(employee, 'Back And Forth');
  await setClientStage(employee, c.clientId, 'Confirmed');
  await setClientStage(employee, c.clientId, 'Waiting'); // by hand, either way, no reason needed
  await send(employee, dep(jevQuote), 'quote 10 cotton at 20%', c.threadId);
  await doIt(employee, c.threadId, (await messages(employee, c.threadId)).at(-1)!.approval_id!);
  expect((await getClient(employee, c.clientId)).stage).toBe('Quoted');
  await setClientStage(employee, c.clientId, 'Paid');
  await send(employee, dep(jevQuote), 'quote 10 cotton at 20%', c.threadId);
  await doIt(employee, c.threadId, (await messages(employee, c.threadId)).at(-1)!.approval_id!);
  expect((await getClient(employee, c.clientId)).stage).toBe('Paid');
});

test('quoting several clients at once: each client at the first stage gets its own preview, one with no way to quote is skipped with the reason, and one button approves them all', async () => {
  const { admin, employee } = await setup();
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const a = await createClient(admin, 'Alpha'), b = await createClient(admin, 'Beta'), done = await createClient(admin, 'Gamma');
  await setClientStage(admin, done.clientId, 'Quoted');
  const origin = await newThread(admin, { title: 'Weekly', agent: null });
  await send(admin, dep(jevBulk), 'quote everyone who has not been quoted, 20 cotton at 10%', origin);
  const summary = (await messages(admin, origin)).at(-1)!;
  expect(summary.content).toContain('prepared 2 quotes');
  expect(summary.content).toContain('- Alpha');
  expect(summary.content).not.toContain('Gamma');
  expect(summary.approval_id).toBeTruthy();
  for (const c of [a, b]) expect((await messages(admin, c.threadId)).at(-1)!.content).toContain('Total 220 USD');
  expect((await messages(admin, done.threadId)).length).toBe(0);
  expect((await admin.dal.find<{ status: string }>('quotes')).every((q) => q.status === 'draft')).toBe(true); // nothing is done until the button
  expect((await bulkWaiting(admin, origin)).has(summary.approval_id!)).toBe(true);
  await doAll(employee, origin, summary.approval_id!); // an employee who cannot see these clients approves none of them
  expect((await messages(admin, origin)).at(-1)!.content).toContain('Approved 0 quotes');
  expect((await admin.dal.find<{ status: string }>('quotes')).every((q) => q.status === 'draft')).toBe(true);
  await doAll(admin, origin, summary.approval_id!);
  expect((await admin.dal.find<{ status: string }>('quotes')).filter((q) => q.status === 'approved')).toHaveLength(2);
  expect((await getClient(admin, a.clientId)).stage).toBe('Quoted');
  expect((await messages(admin, origin)).at(-1)!.content).toContain('Approved 2 quotes');
  expect((await bulkWaiting(admin, origin)).size).toBe(0);

  // a client the price list cannot quote is skipped with the reason, not guessed
  const d = await createClient(admin, 'Delta');
  await send(admin, dep(jevBulk), 'quote everyone who has not been quoted, 20 wool at 10%', origin);
  const again = (await messages(admin, origin)).at(-1)!.content;
  expect(again).toContain('did not prepare any quote');
  expect(again).toContain('Delta');
  void d;
});

test('owner view: exceptions show reason, source and a link, resolve away, never include another tenant, and nothing is split by person', async () => {
  const { db, admin } = await setup();
  const other = (await org(db, 'b@y.test')).actor;
  await priced(admin, [{ item: 'cotton', cost: 10 }]);
  const a = await createClient(admin, 'Acme');
  const b = await createClient(other, 'Zed Ltd');
  await db.query(`INSERT INTO client_payments (id, tenant_id, counterparty_id, amount, status, marked_by) VALUES (gen_random_uuid(), $1, $2, 5, 'awaiting_check', $3)`, [admin.dal.tenantId, a.clientId, admin.profileId]);
  const v = (await ownerView(admin))!;
  const ex = v.exceptions.find((x) => x.key === 'owner.exc.payments')!;
  expect(ex).toMatchObject({ n: 1, source: 'owner.src.payments' });
  expect(ex.clients).toEqual([{ name: 'Acme', href: `/chat/t/${a.threadId}/client` }]);
  const html = ownerHtml({ lang: 'en', path: '/inbox' }, v);
  expect(html).toContain(`/chat/t/${a.threadId}/client`);
  expect(html).not.toContain('Zed Ltd'); // the other tenant's client never appears
  expect(JSON.stringify(v)).not.toContain(b.clientId);
  expect(html).not.toMatch(/per (person|staff)|ranking|leaderboard/i);
  await db.query(`UPDATE client_payments SET status = 'confirmed'`); // resolved: the exception goes
  expect((await ownerView(admin))!.exceptions.some((x) => x.key === 'owner.exc.payments')).toBe(false);
  expect(ownerHtml({ lang: 'en', path: '/inbox' }, (await ownerView(admin))!)).toContain('Nothing needs you');
});
