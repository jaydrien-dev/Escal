import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import type { Brain } from '../agents/llm.ts';
import { activeObjectives, addObjective, closeObjective, moveState, objectivesBrief, recordResult } from '../agents/objectives.ts';
import { parsePlan, sweepOperator } from '../agents/operator.ts';
import { addMember, appDb, org } from './helpers.ts';

// Session 23: objectives, moves, and results that are only a person's words.
const reply = (content: string): Brain => async () => ({ content, toolCalls: [] }) as never;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const moves = async (a: Awaited<ReturnType<typeof org>>['actor']) => a.dal.find<{ id: string; objective_id: string; result: string | null; why: string | null; said_by: string | null }>('moves');

test('an objective needs a target and a day, and only an admin sets it', async () => {
  const db = await appDb(), a = (await org(db)).actor;
  const emp = await authenticate(db, (await addMember(db, a, 'e@x.test', 'employee')).token);
  await expect(addObjective(emp, 'Win ten new paying clients', day(30))).rejects.toThrow('admin only');
  await expect(addObjective(a, 'x', day(30))).rejects.toThrow('short sentence');
  await expect(addObjective(a, 'Win ten new paying clients', 'soon')).rejects.toThrow('Pick the day');
  await expect(addObjective(a, 'Win ten new paying clients', day(-5))).rejects.toThrow('already passed');
  await addObjective(a, 'Win ten new paying clients', day(30));
  expect(await activeObjectives(a.dal)).toHaveLength(1);
});

test('with objectives set, every job names one and is recorded as a move; one that serves none is dropped', async () => {
  const a = (await org(await appDb())).actor;
  const id = await addObjective(a, 'Win ten new paying clients', day(30));
  const text = JSON.stringify([
    { agent: 'admin', goal: 'List every client who has not been contacted in a month.', objective: 1, why: 'Nothing has been tried yet.' },
    { agent: 'admin', goal: 'Tidy the filing tree for the whole business.' },
    { agent: 'admin', goal: 'Serve an objective that does not exist at all.', objective: 5 },
  ]);
  expect(parsePlan(text, 1)).toHaveLength(1);
  expect(parsePlan(text, 0)).toHaveLength(3); // no objectives set: as before
  expect(await sweepOperator(a.dal, reply(text))).toBe(1);
  const [m] = await moves(a);
  expect(m).toMatchObject({ objective_id: id, result: null, why: 'Nothing has been tried yet.' });
  const [t] = (await a.dal.find<{ context: string }>('agent_tasks')).filter((x) => x.context?.startsWith('Operator:'));
  expect(t.context).toContain('Win ten new paying clients');
});

test('a move with no word after its window is unknown, never a success; the operator is told', async () => {
  const a = (await org(await appDb())).actor, now = new Date();
  await addObjective(a, 'Win ten new paying clients', day(30));
  await sweepOperator(a.dal, reply(JSON.stringify([{ agent: 'admin', goal: 'Draft outreach to past enquiries.', objective: 1 }])), now);
  const [m] = await a.dal.find<{ result: null; window_days: number; created_at: string }>('moves');
  expect(moveState(m, now)).toBe('waiting');
  expect(moveState(m, new Date(+now + 8 * 86_400_000))).toBe('unknown');
  expect(await objectivesBrief(a.dal, new Date(+now + 8 * 86_400_000))).toContain('unknown');
});

test('a result is a person\'s words, said once; a bad lesson saves nothing; a good one is kept', async () => {
  const db = await appDb(), a = (await org(db)).actor;
  const emp = await authenticate(db, (await addMember(db, a, 'e@x.test', 'employee')).token);
  await addObjective(a, 'Win ten new paying clients', day(30));
  await sweepOperator(a.dal, reply(JSON.stringify([{ agent: 'admin', goal: 'Draft outreach to past enquiries.', objective: 1 }])));
  const [m] = await moves(a);
  await expect(recordResult(emp, m.id, 'worked', 'Two replied')).rejects.toThrow('admin only');
  await expect(recordResult(a, m.id, 'worked', '')).rejects.toThrow('few words');
  await expect(recordResult(a, m.id, 'worked', 'Two replied', 'It got 2 replies')).rejects.toThrow(); // a figure in a lesson
  expect((await moves(a))[0].result).toBeNull();
  await recordResult(a, m.id, 'worked', 'Two of them replied', 'Short personal notes to past enquiries get replies');
  expect((await moves(a))[0]).toMatchObject({ result: 'worked', said_by: a.profileId });
  expect((await a.dal.find<{ advice: string }>('lessons')).map((l) => l.advice)).toEqual(['repeat']);
  await expect(recordResult(a, m.id, 'failed', 'Changed my mind')).rejects.toThrow('already has a result');
});

test('closing an objective stops the operator naming it', async () => {
  const a = (await org(await appDb())).actor;
  const id = await addObjective(a, 'Win ten new paying clients', day(30));
  await closeObjective(a, id, 'met');
  expect(await objectivesBrief(a.dal, new Date())).toBe('');
  await expect(closeObjective(a, id, 'dropped')).rejects.toThrow('not open');
});

test('a recorded event after the move marks it worked (said by the platform); an event before it, or none, does not', async () => {
  const { sweepMoveEvents, recordMove } = await import('../agents/objectives.ts');
  const { createClient } = await import('../chat/clients.ts');
  const { appendAudit } = await import('../audit/audit.ts');
  const a = (await org(await appDb())).actor, now = new Date();
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const oid = await addObjective(a, 'Win ten new paying clients', day(30));
  await recordMove(a.dal, { objective_id: oid, task_id: crypto.randomUUID(), client_id: c.clientId, what: 'Follow up with Acme about a quote.' });
  expect(await sweepMoveEvents(a.dal, now)).toBe(0);
  await appendAudit(a.dal, { actor: a.profileId, action: 'payment.marked', entity: `counterparty:${c.clientId}`, after: { status: 'not_received' } });
  expect(await sweepMoveEvents(a.dal, now)).toBe(0); // "not received" is not an event of success
  await appendAudit(a.dal, { actor: a.profileId, action: 'payment.marked', entity: `counterparty:${c.clientId}`, after: { status: 'received' } });
  expect(await sweepMoveEvents(a.dal, now)).toBe(1);
  expect((await moves(a))[0]).toMatchObject({ result: 'worked', said_by: 'system:events' });
  expect(await sweepMoveEvents(a.dal, now)).toBe(0); // said once
});

test('a helper writes a lesson only from a move with a result, once, and in general words', async () => {
  const { saveHelperLesson, recordMove, movesToLearnFrom } = await import('../agents/objectives.ts');
  const a = (await org(await appDb())).actor;
  const oid = await addObjective(a, 'Win ten new paying clients', day(30));
  await recordMove(a.dal, { objective_id: oid, task_id: crypto.randomUUID(), what: 'Draft outreach to past enquiries.' });
  const [m] = await moves(a);
  expect(await saveHelperLesson(a, 'sales', m.id, 'Short personal notes get replies')).toContain('no result yet');
  await a.dal.update('moves', { result: 'failed', said: 'No one replied' }, { id: m.id });
  expect(await movesToLearnFrom(a.dal)).toHaveLength(1);
  expect(await saveHelperLesson(a, 'sales', m.id, 'It got 3 replies')).toContain('Not saved');
  expect(await saveHelperLesson(a, 'sales', m.id, 'Long generic mass mailings get no replies')).toContain('Saved');
  expect(await saveHelperLesson(a, 'sales', m.id, 'Another sentence about the same thing')).toContain('already');
  expect((await a.dal.find<{ advice: string; created_by: string }>('lessons'))[0]).toMatchObject({ advice: 'avoid', created_by: 'agent:sales' });
  expect(await movesToLearnFrom(a.dal)).toHaveLength(0);
});

test('going backward is a recorded result too: a client marked Lost after a case move (no objective needed) marks it failed, once', async () => {
  const { sweepMoveEvents, recordMove } = await import('../agents/objectives.ts');
  const { createClient } = await import('../chat/clients.ts');
  const { appendAudit } = await import('../audit/audit.ts');
  const a = (await org(await appDb())).actor, now = new Date();
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await recordMove(a.dal, { objective_id: null, task_id: crypto.randomUUID(), client_id: c.clientId, what: 'Chase the quote.', why: 'client case' });
  expect(await sweepMoveEvents(a.dal, now)).toBe(0);
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.stage_changed', entity: `counterparty:${c.clientId}`, before: { stage: 'Quoted' }, after: { stage: 'Lost', by: 'person' } });
  expect(await sweepMoveEvents(a.dal, now)).toBe(1);
  expect((await moves(a))[0]).toMatchObject({ result: 'failed', said_by: 'system:events' });
  expect(await sweepMoveEvents(a.dal, now)).toBe(0);
});

test('what the business learned from results is shown to every helper', async () => {
  const { lessonsBrief } = await import('../agents/lessons.ts');
  const a = (await org(await appDb())).actor;
  expect(await lessonsBrief(a)).toBe('');
  await a.dal.insert('lessons', { id: crypto.randomUUID(), tried: 'Short personal notes get replies', result: 'worked', advice: 'repeat', origin: 'own', created_by: 'agent:sales' });
  expect(await lessonsBrief(a)).toContain('worked: Short personal notes get replies');
});
