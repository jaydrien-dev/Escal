import { expect, test } from 'vitest';
import { addObjective, objectivesBrief, recordMove, sweepMoveReplies } from '../agents/objectives.ts';
import { sweepOperator } from '../agents/operator.ts';
import type { Brain } from '../agents/llm.ts';
import { appendAudit } from '../audit/audit.ts';
import { createClient } from '../chat/clients.ts';
import { appDb, org } from './helpers.ts';

// Session 30: the operator reads a client's chat back for what came of a move, and starts two habits by itself (a lesson from every move with a result; a proposed call for a quote nobody has answered).
const DAY = 86_400_000;
const none: Brain = async () => ({ content: '[]', toolCalls: [] }) as never;
const jobs = async (a: Awaited<ReturnType<typeof org>>['actor']) => (await a.dal.find<{ agent: string; goal: string; context: string | null; thread_id: string | null }>('agent_tasks')).filter((t) => t.context?.startsWith('Operator:'));

test('a client who writes back after a move is noted once, never counted as a result; a teammate\'s message and an old one are not', async () => {
  const a = (await org(await appDb())).actor, now = new Date();
  const c = await createClient(a, 'Alpha Co', { email: 'alpha@client.example.test' });
  const o = await addObjective(a, 'Win 5 new clients this quarter', new Date(+now + 30 * DAY).toISOString().slice(0, 10), now);
  await recordMove(a.dal, { objective_id: o, task_id: crypto.randomUUID(), client_id: c.clientId, what: 'Send a short personal note' });
  expect(await sweepMoveReplies(a.dal, now)).toBe(0); // nothing yet
  await a.dal.insert('chat_messages', { id: crypto.randomUUID(), role: 'user', author: a.profileId, content: 'a teammate talking', thread_id: c.threadId });
  expect(await sweepMoveReplies(a.dal, new Date(+now + 1000))).toBe(0); // a teammate has an author: not the client
  await a.dal.insert('chat_messages', { id: crypto.randomUUID(), role: 'user', author: null, content: 'Thanks, yes please go ahead', thread_id: c.threadId });
  const later = new Date(Date.now() + 5000);
  expect(await sweepMoveReplies(a.dal, later)).toBe(1);
  expect(await sweepMoveReplies(a.dal, later)).toBe(0); // said once
  expect(await objectivesBrief(a.dal, later)).toContain('the client wrote back afterwards, which is not yet a result');
  expect((await a.dal.find<{ result: string | null }>('moves'))[0].result).toBeNull();
});

test('a move with a result gets one lesson job a day; a sent quote nobody answered gets one proposed call, only with a calendar connected, and not again within two weeks', async () => {
  const a = (await org(await appDb())).actor, now = new Date();
  const c = await createClient(a, 'Beta Co', { email: 'beta@client.example.test' });
  const qid = crypto.randomUUID();
  await a.dal.insert('quotes', { id: qid, client_id: c.clientId, items: [{ item: 'item-one', quantity: 1, sell: 10, currency: 'MYR' }], status: 'sent' });
  await appendAudit(a.dal, { actor: a.profileId, action: 'quote.approved', entity: `quote:${qid}` });
  const o = await addObjective(a, 'Win 5 new clients this quarter', new Date(+now + 30 * DAY).toISOString().slice(0, 10), now);
  await recordMove(a.dal, { objective_id: o, task_id: crypto.randomUUID(), what: 'Send a short personal note' });
  const [m] = await a.dal.find<{ id: string }>('moves');
  await a.dal.update('moves', { result: 'worked', said: 'Two replied', said_by: a.profileId, decided_at: now }, { id: m.id });

  const t1 = new Date(now.getTime() + 4 * DAY);
  await sweepOperator(a.dal, none, t1);
  expect((await jobs(a)).map((j) => j.agent)).toEqual(['admin']); // the lesson job; no calendar, so no call proposed
  expect((await jobs(a))[0].goal).toContain('write_lesson');

  await a.dal.insert('workplace_accounts', { connection_id: crypto.randomUUID(), auth: 'google', username: 'x@example.test', calendars: [{ id: 'c1', name: 'Main' }] });
  const t2 = new Date(t1.getTime() + 2 * 3_600_000);
  await sweepOperator(a.dal, none, t2);
  const mine = await jobs(a);
  expect(mine.map((j) => j.agent).sort()).toEqual(['admin', 'secretary']); // the lesson job is not started twice in a day
  const call = mine.find((j) => j.agent === 'secretary')!;
  expect(call.goal).toContain('Beta Co');
  expect(call.goal).toContain('add_calendar_event');
  expect(call.thread_id).toBe(c.threadId); // it reports in their chat

  await sweepOperator(a.dal, none, new Date(t2.getTime() + 2 * 3_600_000));
  expect((await jobs(a)).filter((j) => j.agent === 'secretary')).toHaveLength(1); // not again inside two weeks
});

test('a client who has finished is not chased with a call', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Gamma Co', { email: 'gamma@client.example.test' });
  const qid = crypto.randomUUID();
  await a.dal.insert('quotes', { id: qid, client_id: c.clientId, items: [{ item: 'item-one', quantity: 1, sell: 10, currency: 'MYR' }], status: 'sent' });
  await appendAudit(a.dal, { actor: a.profileId, action: 'quote.approved', entity: `quote:${qid}` });
  await a.dal.update('counterparties', { stage: 'Lost' }, { id: c.clientId });
  await a.dal.insert('workplace_accounts', { connection_id: crypto.randomUUID(), auth: 'google', username: 'x@example.test', calendars: [{ id: 'c1', name: 'Main' }] });
  await sweepOperator(a.dal, none, new Date(Date.now() + 4 * DAY));
  expect(await jobs(a)).toHaveLength(0);
});

test('a running business with no client gets one Marketing job a week that prepares a post and outreach; not before it runs, not with a post already waiting, not once it has a client', async () => {
  const { setStage } = await import('../plan/plan.ts');
  const { createApproval } = await import('../approvals/approvals.ts');
  const a = (await org(await appDb())).actor, now = new Date();
  const first = async (t = now) => { await sweepOperator(a.dal, none, t); return (await a.dal.find<{ agent: string; goal: string }>('agent_tasks')).filter((x) => x.agent === 'marketing' && /no client yet/.test(x.goal)); };
  expect(await first()).toHaveLength(0); // the business is not running yet
  await setStage(a, 'running');
  const made = await first(new Date(+now + 3_600_000 * 2));
  expect(made).toHaveLength(1);
  expect(made[0].goal).toMatch(/never invent a fact, a result or a promise of income/);
  expect(made[0].goal).toMatch(/Nothing is posted or sent by you/);
  expect(await first(new Date(+now + 3 * DAY))).toHaveLength(1); // once a week, not again within it
  expect(await first(new Date(+now + 8 * DAY))).toHaveLength(2); // a week later it tries again
  await createApproval(a.dal, { step: 'post_draft', createdBy: 'agent:marketing', proposal: { change: 'A post', before: null, after: { text: 'hi' }, source: { type: 'post', ref: 'agent_output:x', link: '/' }, confidence: { score: 'pending', reason: 'x' }, suggested_action: 'approve' }, data: {}, deadline: new Date(+now + 9 * DAY) });
  expect(await first(new Date(+now + 16 * DAY))).toHaveLength(2); // a post is already waiting for a person: no second one
  await createClient(a, 'First Client', { email: 'first@client.example.test' });
  expect(await first(new Date(+now + 30 * DAY))).toHaveLength(2); // it has a client now
});
