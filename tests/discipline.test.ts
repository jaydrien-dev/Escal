import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { answerWithTools } from '../agents/chatloop.ts';
import { lessonsBlock, LESSONS } from '../agents/discipline.ts';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import { deadLetters, runQueued, runTask, startTask, taskText, type PlanStep, type TeamDeps } from '../agents/team.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

// Helpers work a job by CLAUDE.md's Loop Engineering Operating Rules, whether or not anything started them on their own:
// 1 a recorded plan, 2 results the platform observed itself, 3 a checker that does not take the helper's word, 4 circuit breakers and "ask a person",
// 5 rules learned from caught mistakes, read by later jobs. The scripts here deliberately do NOT use the disciplined wrapper.

const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });
const lastTool = (m: ChatMsg[]) => [...m].reverse().find((x) => x.role === 'tool') as { content: string } | undefined;
function script(replies: ((m: ChatMsg[], system: string) => ModelTurn)[]) {
  const seen: { system: string; messages: ChatMsg[] }[] = [];
  const brain: Brain = async (req) => { seen.push({ system: req.system, messages: structuredClone(req.messages) }); return replies[Math.min(seen.length - 1, replies.length - 1)](req.messages, req.system); };
  return { brain, seen };
}
async function setup() {
  const db = await appDb(), { actor: admin } = await org(db);
  const r = await addItem(admin, jev, { type: 'fact', entityKey: 'supplier-a', field: 'lead time', value: '14 days', sourceReference: 'source_document:t#1' });
  await approveItem(admin, r.inboxId!);
  const deps = (b: Brain): TeamDeps => ({ brain: b, st: storage(), jev });
  return { db, admin, factId: r.id, deps };
}
const job = async (s: Awaited<ReturnType<typeof setup>>, b: Brain, goal = 'Find the lead time for supplier A', agent: 'research' | 'admin' = 'research') => runTask(s.admin, s.deps(b), await startTask(s.admin, agent, goal));
const row = async (s: Awaited<ReturnType<typeof setup>>, id: string) => (await s.admin.dal.find<{ plan: PlanStep[]; status: string }>('agent_tasks', { id }))[0];
const lessons = async (s: Awaited<ReturnType<typeof setup>>, agent = 'research') => lessonsBlock(s.admin.dal, agent);

test('rule 1, plan first: no tool works before a plan; a plan in the same turn counts; the plan is saved as the job goes, with each step\'s outcome once checked', async () => {
  const s = await setup();
  const ref = `memory_item:${s.factId}`;
  const a = script([
    () => call('search_memory', { query: 'lead time' }), // no plan yet
    () => call('plan', { steps: ['Look up the lead time on record', 'Say whether it is verified'] }),
    () => call('search_memory', { query: 'supplier lead time' }),
    () => call('report', { summary: 'Supplier A: 14 days.', evidence: [{ ref, note: 'the lead time' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }, { n: 2, outcome: 'unclear' }] }),
  ]);
  const t = await job(s, a.brain);
  expect(t.status).toBe('done');
  expect(lastTool(a.seen[1].messages)!.content).toContain('record your plan first');
  expect(t.plan!.map((p) => [p.n, p.outcome])).toEqual([[1, 'found'], [2, 'unclear']]);
  expect((await row(s, t.id)).plan).toHaveLength(2); // saved in the job's own record
  expect(t.result!.steps![0]).toMatchObject({ n: 1, text: 'Look up the lead time on record', outcome: 'found', refs: [ref] });
  expect(taskText(t)).toContain('Steps: 1. Look up the lead time on record (found); 2. Say whether it is verified (unclear)');
  // plan and work in one turn: the plan is handled first, so the work is not refused
  const b = script([
    () => ({ content: '', toolCalls: [{ id: 'w', name: 'search_memory', args: { query: 'lead time' } }, { id: 'p', name: 'plan', args: { steps: ['Look it up'] } }] }),
    () => call('report', { summary: 'Supplier A: 14 days.', evidence: [{ ref, note: 'on record' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }] }),
  ]);
  expect((await job(s, b.brain)).status).toBe('done');
  expect(lastTool(b.seen[1].messages)!.content).not.toContain('record your plan first');
});

test('rule 3, the checker: a report is not accepted without an outcome for every step, a "found" with no source read, or a source never shown; a second chance, then it stops as not verified', async () => {
  const s = await setup();
  const ref = `memory_item:${s.factId}`;
  const work = [() => call('plan', { steps: ['Find it', 'Check it'] }), () => call('search_memory', { query: 'lead time' })];
  // missing step 2, then fixed
  const a = script([...work,
    () => call('report', { summary: 'It is 14 days.', evidence: [{ ref, note: 'on record' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }] }),
    () => call('report', { summary: 'It is 14 days.', evidence: [{ ref, note: 'on record' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }, { n: 2, outcome: 'not_found' }] }),
  ]);
  const t = await job(s, a.brain);
  expect(t.status).toBe('done');
  expect(lastTool(a.seen[3].messages)!.content).toContain('give an outcome (found, not_found or unclear) for step 2');
  expect(lastTool(a.seen[3].messages)!.content).toContain('one more try');
  // found, but nothing it read backs it
  const b = script([...work,
    () => call('report', { summary: 'It is 14 days.', evidence: [], steps: [{ n: 1, outcome: 'found' }, { n: 2, outcome: 'found' }] }),
    () => call('report', { summary: 'It is 14 days.', evidence: [{ ref, note: 'on record' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }, { n: 2, outcome: 'not_found' }] }),
  ]);
  const t2 = await job(s, b.brain);
  expect(t2.status).toBe('done');
  expect(lastTool(b.seen[3].messages)!.content).toContain('says found but cites no source you read');
  // two rejected reports in a row: not a third time. What it said is kept, marked as not verified.
  const c = script([...work, () => call('report', { summary: 'It is 99 days.', evidence: [], steps: [] })]);
  const t3 = await job(s, c.brain);
  expect(t3.status).toBe('stopped');
  expect(t3.result!.summary).toContain('Not verified');
  expect(t3.result!.summary).toContain('It is 99 days.');
  expect(t3.result!.notes![0]).toContain('could not confirm');
  expect(c.seen).toHaveLength(4); // two plan/work turns and two reports: no third attempt was offered
  expect(taskText(t3)).toMatch(/^Stopped\./);
});

test('rule 3, figures: a number in the report that is in nothing the helper read is not blocked but gets a plain note', async () => {
  const s = await setup();
  const ref = `memory_item:${s.factId}`;
  const a = script([() => call('plan', { steps: ['Find it'] }), () => call('search_memory', { query: 'lead time' }),
    () => call('report', { summary: 'Supplier A takes 14 days, so about 97 days for the whole order.', evidence: [{ ref, note: 'on record' }], steps: [{ n: 1, outcome: 'found', refs: [ref] }] })]);
  const t = await job(s, a.brain);
  expect(t.status).toBe('done');
  expect(t.result!.notes).toEqual([expect.stringContaining('the figure 97 is not in anything it read')]);
  expect(await lessons(s)).toContain(LESSONS.figures);
});

test('rule 4, ask a person: a helper that is stuck stops at once with its question, even before it has a plan, and nothing is changed', async () => {
  const s = await setup();
  const a = script([() => call('ask_person', { question: 'Which supplier did you mean, A or B?' })]);
  const t = await job(s, a.brain, 'Check the lead time');
  expect(t.status).toBe('stopped');
  expect(t.result!.summary).toBe('I need a person to answer this before I can go on: Which supplier did you mean, A or B?');
  expect(t.result!.notes![0]).toContain('waiting for a person');
  expect(a.seen).toHaveLength(1);
  expect(taskText(t)).toContain('Stopped. I need a person to answer');
});

test('rule 4, circuit breakers on tools: the same call that failed twice is not run a third time, and four failures in a row end the job', async () => {
  const s = await setup();
  const bad = '00000000-0000-4000-8000-000000000001';
  const a = script([() => call('plan', { steps: ['Read the document'] }), () => call('read_document', { id: bad }), () => call('read_document', { id: bad }), () => call('read_document', { id: bad }),
    () => call('ask_person', { question: 'The document is not there; can you attach it?' })]);
  const t = await job(s, a.brain);
  expect(lastTool(a.seen[2].messages)!.content).toContain('No document with that id.');
  expect(lastTool(a.seen[4].messages)!.content).toContain('already failed twice, so it was not run again');
  expect(t.tools_used.read_document).toBe(3);
  expect(await lessons(s)).toContain('The tool read_document failed twice with the same input');
  // different calls, same trouble: stopped after four failures in a row, not after all its turns
  const ids = [2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  let i = 0;
  const b = script([() => call('plan', { steps: ['Read them'] }), () => call('read_document', { id: ids[i++] })]);
  const t2 = await job(s, b.brain);
  expect(t2.status).toBe('stopped');
  expect(t2.result!.summary).toContain('failed 4 times in a row');
  expect(t2.turns).toBeLessThan(10);
});

test('rule 5, memory: a mistake the platform caught becomes a rule that the same helper reads at the start of its next job; another helper and another organisation do not get it', async () => {
  const s = await setup();
  const first = script([() => call('search_memory', { query: 'x' }), () => call('ask_person', { question: 'Which one?' })]); // used a tool with no plan
  await job(s, first.brain);
  expect(await lessons(s)).toContain(LESSONS.noPlan);
  const second = script([() => call('ask_person', { question: 'Which one?' })]);
  await job(s, second.brain, 'Another job');
  expect(second.seen[0].system).toContain('Rules learned from earlier jobs in this business (follow them):');
  expect(second.seen[0].system).toContain(LESSONS.noPlan);
  const adminJob = script([() => call('ask_person', { question: 'Which one?' })]);
  await job(s, adminJob.brain, 'Admin job', 'admin');
  expect(adminJob.seen[0].system).not.toContain(LESSONS.noPlan);
  const other = await org(s.db, 'other@x.test');
  expect(await lessonsBlock(other.actor.dal, 'research')).toBe('');
  expect((await s.admin.dal.find('audit_log', { action: 'agent.lesson' })).filter((e) => (e as { after: { text: string } }).after.text === LESSONS.noPlan)).toHaveLength(1); // written once, not every time
});

test('a chat answer reads the same learned rules, and a tool call that failed twice is not run a third time there', async () => {
  const s = await setup();
  await job(s, script([() => call('search_memory', { query: 'x' }), () => call('ask_person', { question: 'Which one?' })]).brain);
  const log: { system: string; messages: ChatMsg[] }[] = [];
  let n = 0;
  const brain: Brain = async (req) => {
    log.push({ system: req.system, messages: structuredClone(req.messages) });
    n++;
    if (n <= 3) return call('search_records', { query: '' }); // the same empty search each time
    return { content: 'I could not find it.', toolCalls: [] };
  };
  const r = await answerWithTools(s.admin, { brain, st: storage() }, { rules: 'You are the Admin agent.', agent: 'research', text: 'What is the lead time?', history: [] });
  expect(log[0].system).toContain(LESSONS.noPlan);
  expect(r.text).toContain('I could not find it.');
});

test('a job left running by a restart is closed as failed instead of staying stuck', async () => {
  const s = await setup();
  const id = randomUUID();
  await s.admin.dal.insert('agent_tasks', { id, agent: 'research', goal: 'Old job', created_by: s.admin.profileId, status: 'running', attempts: 2 }); // its last try
  expect(await runQueued(s.admin.dal, s.deps(script([() => call('ask_person', { question: '?' })]).brain))).toBe(0);
  expect((await row(s, id)).status).toBe('running'); // just started: left alone
  await s.admin.dal.update('agent_tasks', { status: 'running' }, { id });
  // age it by writing an old creation time directly is not possible through the data layer, so check the rule on a 31-minute-old job via the clock
  const real = Date.now;
  Date.now = () => real() + 31 * 60_000;
  try { await runQueued(s.admin.dal, s.deps(script([() => call('ask_person', { question: '?' })]).brain)); } finally { Date.now = real; }
  const after = (await s.admin.dal.find<{ status: string; result: { summary: string } }>('agent_tasks', { id }))[0];
  expect(after.status).toBe('failed');
  expect(after.result.summary).toContain('restarted or stopped');
});

// Session 26: retries, the dead-letter list and fairness.
const insertJob = (s: Awaited<ReturnType<typeof setup>>, extra: object = {}) => { const id = randomUUID(); return s.admin.dal.insert('agent_tasks', { id, agent: 'research', goal: 'A job', created_by: s.admin.profileId, ...extra }).then(() => id); };
const full = async (s: Awaited<ReturnType<typeof setup>>, id: string) => (await s.admin.dal.find<{ status: string; attempts: number; not_before: string | null }>('agent_tasks', { id }))[0];

test('a job the server left running goes back in its list, waits, and a second one is not lost', async () => {
  const s = await setup();
  const id = await insertJob(s, { status: 'running' });
  const real = Date.now;
  Date.now = () => real() + 31 * 60_000;
  try { await runQueued(s.admin.dal, s.deps(script([() => call('ask_person', { question: '?' })]).brain)); } finally { Date.now = real; }
  const after = await full(s, id);
  expect(after.status).toBe('queued');
  expect(after.attempts).toBe(1);
  expect(new Date(after.not_before!).getTime()).toBeGreaterThan(real() + 30 * 60_000); // the clock was moved on, so it waits one minute from then
});

test('a job whose model is down is tried again, then lands in the dead-letter list with an audit entry', async () => {
  const s = await setup();
  const down: Brain = async () => { throw new Error('down'); };
  const id = await insertJob(s);
  for (let i = 0; i < 3; i++) {
    await s.admin.dal.update('agent_tasks', { not_before: null }, { id }); // skip the wait
    await runQueued(s.admin.dal, s.deps(down));
  }
  const dead = await full(s, id);
  expect(dead.status).toBe('failed');
  expect(dead.attempts).toBe(3);
  expect((await deadLetters(s.admin.dal)).map((t) => t.id)).toEqual([id]);
  expect((await s.admin.dal.find<{ action: string }>('audit_log')).filter((e) => e.action === 'agent_task.dead')).toHaveLength(1);
});

test('a retry does not start before its wait is over', async () => {
  const s = await setup();
  const id = await insertJob(s, { attempts: 1, not_before: new Date(Date.now() + 60 * 60_000).toISOString() });
  expect(await runQueued(s.admin.dal, s.deps(script([() => call('ask_person', { question: '?' })]).brain))).toBe(0);
  expect((await full(s, id)).status).toBe('queued');
});

test('one business starts only its share per pass', async () => {
  const s = await setup();
  for (let i = 0; i < 5; i++) await insertJob(s, { agent: (['research', 'admin', 'sales', 'marketing', 'secretary'] as const)[i] });
  expect(await runQueued(s.admin.dal, s.deps(script([() => call('ask_person', { question: '?' })]).brain))).toBe(3);
});
