import { expect, test, vi } from 'vitest';
import { approve, createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import type { Writer } from '../agents/writer.ts';
import type { Definition } from '../workflows/definition.ts';
import { dispatchRuns, productionExecutors, type Trigger } from '../workflows/dispatch.ts';
import { createDraft, requestWorkflowActivation, sandboxRun, setDryRun } from '../workflows/engine.ts';
import { storage } from './fixtures.ts';
import { setAgentPaused } from '../agents/core.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';
import { dailyLimit, mayRunAutomatically, setDailyLimit, usageToday } from '../workflows/usage.ts';

// Jev says yes to a message that mentions a quote, "maybe" is unsure, anything else is no. It also rates a fact as general.
const jev: Jev = allowPrivacy({
  threshold: 0.7,
  client: { async call(state, qs) {
    const q = qs.q as JevQuestion, keys = q.type === 'choice' ? Object.keys(q.criteria) : [], text = String((state as { text?: string }).text ?? '');
    if (keys.includes('yes') && keys.includes('no')) return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: /quote/i.test(text) ? 'yes' : 'no', confidence: /maybe/i.test(text) ? 0.4 : 0.95 } } };
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('general') ? 'general' : keys[0], confidence: 0.95 } } };
  } },
});
const jevDown: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
const calls: string[] = [];
const rulesSeen: string[] = [];
const writer: Writer = { model: 'stub', promptVersion: 'stub', async write(rules, input) { rulesSeen.push(rules); calls.push(input); return `WRITTEN(${input.split('\n')[0]})`; } };

const def = (over: Partial<Definition> = {}): Definition => ({
  name: 'Answer quote requests', summary: 'When a quote request arrives, read it, look up the price list and draft a reply.',
  trigger: { type: 'new_email', label: 'A quote request arrives by email' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the request' }, { id: 's2', type: 'lookup', label: 'Look up the price list' },
    { id: 's3', type: 'draft', label: 'Draft the reply' }, { id: 's4', type: 'compute', label: 'Work out the total' },
  ],
  ...over,
});

async function setup(d: Definition = def(), practice = true) {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const st = storage();
  const fact = await addItem(admin, jev, { type: 'fact', entityKey: 'price-list', field: 'widget', value: '4.20 USD', sourceReference: 'source_document:t#1' });
  await approveItem(admin, fact.inboxId!);
  const wf = await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, wf, d, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(admin.dal, r.versionId!);
  await approve(admin, await requestWorkflowActivation(admin, r.versionId!));
  if (!practice) await setDryRun(admin, wf, false);
  const mail = async (text: string, thread: string): Promise<Trigger> => ({ type: 'new_email', thread_key: thread, document_id: (await ingest(admin, st, { filename: `m${Math.random()}.txt`, bytes: Buffer.from(text) })).id });
  return { db, admin, st, wf, mail, deps: { jev, writer, st } };
}

test('new mail that a live workflow is for starts one real run: it reads the message, finds what is saved, and drafts; the same conversation never starts a second', async () => {
  const s = await setup();
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  try {
    calls.length = 0;
    const t = await s.mail('Hello, please send me a quote for 10 widgets. Thanks.', '<t1@m.test>');
    expect(await dispatchRuns(s.admin.dal, t, s.deps)).toBe(1);
    const [run] = await s.admin.dal.find<{ trigger: Trigger; status: string; steps: { id: string; status: string; output: unknown }[] }>('runs', { sandbox: false });
    expect(run.trigger).toMatchObject({ type: 'new_email', thread_key: '<t1@m.test>' });
    expect(run.status).toBe('closed');
    const out = (id: string) => run.steps.find((x) => x.id === id)?.output;
    expect(out('s1')).toMatchObject({ text: expect.stringContaining('quote for 10 widgets'), source: `source_document:${t.document_id}` }); // what the message says, with its source
    expect(String(out('s2'))).toContain('price-list · widget: 4.20 USD'); // what is saved, with its source
    expect(String(out('s3'))).toBe('WRITTEN(Step: Draft the reply)');
    expect(calls[0]).toContain('Inputs:'); // the model got the step and the earlier results, nothing else
    expect(await dispatchRuns(s.admin.dal, t, s.deps)).toBe(0); // one run per conversation
    expect(await s.admin.dal.find('runs', { sandbox: false })).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled(); // nothing went anywhere
    expect((await s.admin.dal.find<{ run_id: string | null }>('approvals')).filter((x) => x.run_id)).toEqual([]); // no card for a run that only reads
  } finally { vi.unstubAllGlobals(); }
});

test('nothing is started on a guess: another kind of message, an unsure Jev, Jev down, another trigger, or a workflow that is not live', async () => {
  const s = await setup();
  const other = await s.mail('Lunch on Friday? Cheers.', '<t2@m.test>');
  expect(await dispatchRuns(s.admin.dal, other, s.deps)).toBe(0);
  const maybe = await s.mail('Maybe a quote, I am not sure what I want.', '<t3@m.test>');
  expect(await dispatchRuns(s.admin.dal, maybe, s.deps)).toBe(0);
  const quote = await s.mail('A quote please.', '<t4@m.test>');
  expect(await dispatchRuns(s.admin.dal, quote, { ...s.deps, jev: jevDown })).toBe(0);
  expect(await dispatchRuns(s.admin.dal, { ...quote, type: 'price_change' }, s.deps)).toBe(0); // this workflow starts from email only
  expect(await s.admin.dal.find('runs', { sandbox: false })).toEqual([]);
  expect((await listAudit(s.admin.dal) as { action: string }[]).filter((e) => e.action === 'dispatch.unsure').length).toBe(2); // the unsure one and the Jev outage: said, not guessed

  const draft = await createDraft(s.admin.dal, await createWorkflow(s.admin, 'Not live'), def(), 'agent:builder'); // a draft is not live
  void draft;
  expect(await dispatchRuns(s.admin.dal, quote, s.deps)).toBe(1); // only the live one starts
});

test('out of practice mode a person\'s step becomes a task and the run waits; another organisation\'s workflows are never touched', async () => {
  const d = def({ steps: [def().steps[0], { id: 's2', type: 'draft', label: 'Send the reply', execution: 'assisted', evidence: ['reply_email'] }, def().steps[3]] });
  const s = await setup(d, false);
  const other = await setup();
  const t = await s.mail('Please send a quote.', '<t5@m.test>');
  expect(await dispatchRuns(s.admin.dal, t, s.deps)).toBe(1);
  const [task] = await s.admin.dal.find<{ label: string; prepared: string }>('workflow_tasks');
  expect(task).toMatchObject({ label: 'Send the reply' });
  expect(task.prepared).toContain('quote');
  expect(await other.admin.dal.find('runs', { sandbox: false })).toEqual([]);
  expect(await other.admin.dal.find('workflow_tasks')).toEqual([]);
  // the steps that run by themselves only read and write text: no executor exists for changing a record or sending
  expect(Object.keys(productionExecutors(s.admin.dal, s.deps)).sort()).toEqual(['compare', 'compute', 'decision', 'draft', 'extract', 'lookup'] /* decision only picks a path with Jev; it acts on nothing */);
});

test('automatic work has a daily ceiling: at the limit nothing new starts, it says so once, mail is untouched, and tomorrow it carries on', async () => {
  const s = await setup();
  expect(await dailyLimit(s.admin.dal)).toBe(300); // a default, so nothing can run away unnoticed
  await expect(setDailyLimit(s.admin, 0)).rejects.toThrow('whole number');
  await expect(setDailyLimit(s.admin, 1.5)).rejects.toThrow('whole number');
  await setDailyLimit(s.admin, 3);
  expect(await dailyLimit(s.admin.dal)).toBe(3);

  const first = await s.mail('A quote please.', '<u1@m.test>');
  expect(await dispatchRuns(s.admin.dal, first, s.deps)).toBe(1); // reading, drafting and working out: 3 model calls
  const u = await usageToday(s.admin.dal);
  expect(u).toMatchObject({ calls: 3, limit: 3, paused: true, stopped: 0 });
  const second = await s.mail('Another quote please.', '<u2@m.test>');
  expect(await dispatchRuns(s.admin.dal, second, s.deps)).toBe(0); // paused: nothing starts
  expect(await dispatchRuns(s.admin.dal, second, s.deps)).toBe(0);
  const said = (await listAudit(s.admin.dal) as { action: string; after: { calls: number; limit: number } }[]).filter((e) => e.action === 'usage.limit_reached');
  expect(said).toHaveLength(1); // written down once a day, not on every message
  expect(said[0].after).toEqual({ calls: 3, limit: 3 });
  expect(await mayRunAutomatically(s.admin.dal, new Date(Date.now() + 86_400_000))).toBe(true); // tomorrow
  expect(await s.admin.dal.find('runs', { sandbox: false })).toHaveLength(1);
});

test('each step is done by the helper it was given: the model is told who it is, and a paused helper step waits for a person', async () => {
  const d = def({ steps: [def().steps[0], { id: 's2', type: 'draft', label: 'Draft the campaign note', agents: ['marketing'] }, { id: 's3', type: 'compute', label: 'Work out the total', agents: ['sales'] }] });
  const s = await setup(d);
  rulesSeen.length = 0;
  const first = await s.mail('A quote please for the campaign.', '<h1@m.test>');
  expect(await dispatchRuns(s.admin.dal, first, s.deps)).toBe(1);
  expect(rulesSeen[0]).toContain('You are the Marketing agent');
  expect(rulesSeen[1]).toContain('You are the Sales and service agent');
  expect(rulesSeen[0]).toContain('Never invent a figure');

  await setAgentPaused(s.admin, 'marketing', true);
  const second = await s.mail('Another quote please.', '<h2@m.test>');
  expect(await dispatchRuns(s.admin.dal, second, s.deps)).toBe(1);
  const runs = await s.admin.dal.find<{ trigger: { thread_key: string }; status: string; outputs: { reason?: string } | null }>('runs', { sandbox: false });
  const stopped = runs.find((r) => r.trigger.thread_key === '<h2@m.test>')!;
  expect(stopped.status).toBe('escalated'); // the step waits for a person, with a plain reason
  expect(stopped.outputs?.reason).toContain('Marketing agent is paused');
});
