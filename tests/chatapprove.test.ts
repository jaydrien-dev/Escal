import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { messages, send, type ChatDeps } from '../chat/chat.ts';
import { createClient, getClient } from '../chat/clients.ts';
import { prepareMessage, waitingApprovals, type QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// Deciding from the chat: the same decision as the button, read by Jev.
async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  const c = await createClient(employee, 'Mine');
  return { admin, employee, ...c };
}
// The last percentage said wins, so "make it 20%" after "at 10%" is read as 20.
const quoter: QuoteParser = async (text, items) => {
  const item = items.find((i) => text.toLowerCase().includes(i.toLowerCase()));
  const m = [...text.matchAll(/(\d+)%/g)].at(-1);
  const q = text.match(/(\d+)\s/);
  return item ? { lines: [{ item, quantity: q ? Number(q[1]) : undefined, markup: m ? Number(m[1]) / 100 : undefined }] } : { lines: [] };
};
const label = (r: string) => /^(yes|ok do it|send it)/i.test(r) ? 'approve' : /^(no\b|scrap)/i.test(r) ? 'decline' : /^(make it|change)/i.test(r) ? 'change' : /quote/i.test(r) ? 'quote' : 'other';
const jevFor = (f: (r: string) => string): Jev => allowPrivacy({ threshold: 0.7, client: { async call(s) { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: f(String((s as { request?: string }).request ?? '')), confidence: 0.95 } } }; } } });
const jev = jevFor(label);
const writer = { model: 'stub', promptVersion: 't', write: async (_i: string, input: string) => input.split('Message:\n')[1].split('\n\nWhat to change')[0].replace('Thank you', 'Many thanks') };
const deps = { jev, quoter, drafter: undefined as never, writer } as ChatDeps;
const lastMsg = async (u: Parameters<typeof messages>[0], t: string) => (await messages(u, t)).at(-1)!;

test('"yes" in the chat approves the waiting quote exactly like the button, and is audited', async () => {
  const { admin, employee, threadId, clientId } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  const id = (await lastMsg(employee, threadId)).approval_id!;
  await send(employee, deps, 'yes', threadId);
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('approved');
  expect((await getClient(employee, clientId)).stage).toBe('Quoted');
  expect((await lastMsg(employee, threadId)).content).toContain('Done');
  expect((await waitingApprovals(employee, threadId)).has(id)).toBe(false);
  expect((await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action)).toEqual(expect.arrayContaining(['approval.approved', 'approval.decided_in_chat']));
});

test('"no" declines it with the persons own words as the reason, and nothing is approved', async () => {
  const { admin, employee, threadId } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  await send(employee, deps, 'no, scrap it', threadId);
  expect((await admin.dal.find<{ status: string; reason: string }>('approvals'))[0]).toMatchObject({ status: 'rejected', reason: 'no, scrap it' });
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).not.toBe('approved');
});

test('a change makes a new preview by the usual price rules and closes the old one', async () => {
  const { employee, threadId, admin } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  const old = (await lastMsg(employee, threadId)).approval_id!;
  await send(employee, deps, 'make it 20%', threadId);
  const now = await lastMsg(employee, threadId);
  expect(now.content).toContain('5 × item-one at 12 USD per kg'); // 10 + 20%
  expect(now.approval_id).not.toBe(old);
  expect([...(await waitingApprovals(employee, threadId))]).toEqual([now.approval_id]);
  expect((await admin.dal.find<{ id: string; status: string }>('approvals')).find((x) => x.id === old)!.status).toBe('rejected');
});

test('a change that cannot be made leaves the original waiting', async () => {
  const { employee, threadId } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  const old = (await lastMsg(employee, threadId)).approval_id!;
  await send(employee, { ...deps, quoter: async () => ({ lines: [{ item: 'item-three', quantity: 5, markup: 0.2 }] }) }, 'make it item-three at 20%', threadId); // no price on record for item-three
  expect([...(await waitingApprovals(employee, threadId))]).toEqual([old]);
});

test('a message card is rewritten with only the asked change and replaced by a new card', async () => {
  const { employee, threadId, admin } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  await send(employee, deps, 'yes', threadId);
  await prepareMessage(employee, threadId, 'confirmation');
  const old = (await lastMsg(employee, threadId)).approval_id!;
  await send(employee, deps, 'change the thanks to say many thanks', threadId);
  const now = await lastMsg(employee, threadId);
  expect(now.content).toContain('Many thanks for your order');
  expect(now.approval_id).not.toBe(old);
  expect((await admin.dal.find<{ id: string; status: string }>('approvals')).find((x) => x.id === old)!.status).toBe('rejected');
});

test('an ordinary message is not a decision; two waiting cards are never guessed between; an old card is never answered', async () => {
  const { employee, threadId, admin } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  await send(employee, { ...deps, jev: jevFor(() => 'other') }, 'what is the weather', threadId);
  expect((await admin.dal.find<{ status: string }>('approvals'))[0].status).toBe('pending');
  await send(employee, deps, 'quote him 6 item-one at 10%', threadId); // a second card
  await send(employee, deps, 'yes', threadId);
  expect((await lastMsg(employee, threadId)).content).toContain('will not guess');
  expect((await admin.dal.find<{ status: string }>('approvals')).every((x) => x.status === 'pending')).toBe(true);
  for (let i = 0; i < 9; i++) await admin.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: 'filler', label: null, agent: 'sales', thread_id: threadId, approval_id: null });
  await send(employee, { ...deps, jev: jevFor((r) => (r === 'yes' ? 'approve' : 'other')) }, 'yes', threadId); // both cards are old now
  expect((await admin.dal.find<{ status: string }>('approvals')).every((x) => x.status === 'pending')).toBe(true);
});

test('Jev down: nothing is decided from the chat', async () => {
  const { employee, threadId, admin } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  const down: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };
  await send(employee, { ...deps, jev: down }, 'yes', threadId).catch(() => undefined);
  expect((await admin.dal.find<{ status: string }>('approvals'))[0].status).toBe('pending');
});

test('someone who may not decide this card is told so, nothing changes, and the log says it was refused rather than decided', async () => {
  const { admin, threadId, employee } = await setup();
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  const db = admin.dal.db as never;
  const other = await authenticate(db, (await addMember(db, admin, 'o@x.test', 'employee')).token); // sees the client, does not handle it
  await send(other, deps, 'yes', threadId);
  expect((await lastMsg(other, threadId)).content).toContain('I could not do that');
  expect((await admin.dal.find<{ status: string }>('approvals'))[0].status).toBe('pending');
  const acts = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(acts).toContain('approval.chat_decision_refused');
  expect(acts).not.toContain('approval.decided_in_chat');
});

test('in a chat for several clients, "yes" approves all the quotes it prepared; "no" there declines nothing and says where to do it', async () => {
  const { admin, employee } = await setup(); // one client, at the first stage
  const { newThread } = await import('../chat/chat.ts');
  const t = await newThread(employee, { title: 'Everyone', agent: null });
  const bulk = jevFor((r) => (/everyone/i.test(r) ? 'quote_many' : label(r)));
  await send(employee, { ...deps, jev: bulk }, 'quote everyone 5 item-one at 10%', t);
  expect((await lastMsg(employee, t)).approval_id).toBeTruthy();
  await send(employee, { ...deps, jev: bulk }, 'no', t);
  expect((await lastMsg(employee, t)).content).toContain('did not decline anything here');
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('draft');
  await send(employee, { ...deps, jev: bulk }, 'yes', t);
  expect((await lastMsg(employee, t)).content).toContain('Approved 1 quote');
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('approved');
});

test('a yes in the chat still approves a quote below the margin threshold, with a plain warning in the confirmation', async () => {
  const { admin, employee, threadId } = await setup();
  const { setMarginThreshold } = await import('../agents/sales.ts');
  await setMarginThreshold(admin, 0.5); // wants at least 50% over cost; the quote is 10%
  await send(employee, deps, 'quote him 5 item-one at 10%', threadId);
  expect((await lastMsg(employee, threadId)).content).toContain('BELOW your margin threshold');
  await send(employee, deps, 'yes', threadId);
  const done = (await lastMsg(employee, threadId)).content;
  expect(done).toContain('Warning: this quote is BELOW your margin threshold (10.0% over cost against 50.0%)');
  expect((await admin.dal.find<{ status: string }>('quotes'))[0].status).toBe('approved'); // not blocked
});
