import { expect, test, vi } from 'vitest';
import { authenticate, STEP_TYPES } from '../accounts/accounts.ts';
import { approve, createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { buildWorkflow, type Drafter } from '../workflows/builder.ts';
import { diagram, plan, validateDefinition, type Context, type Definition } from '../workflows/definition.ts';
import { createDraft, requestWorkflowActivation, sandboxRun, setDryRun, startRun, type Executors } from '../workflows/engine.ts';
import { applyExecution } from '../workflows/execution.ts';
import { answerCandidate, completeTask, overrideTask, remindOverdue, taskCounts, taskInbox, watchTasks } from '../workflows/tasks.ts';
import { storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

const CTX: Context = { connectors: [], flags: { whatsapp: false, third_party_send: false } };
const THREAD = '<t1@m.test>';

// Stands in for Jev. The execution question: words in the step decide. The confirmation question: words in the text decide.
function jevStub(calls: string[] = []): Jev {
  return {
    threshold: 0.7,
    client: {
      async call(state, qs) {
        const q = qs.q as JevQuestion, keys = q.type === 'choice' ? Object.keys(q.criteria) : [], text = JSON.stringify(state);
        if (keys.includes('automatic_ok')) {
          calls.push((state as { step: string }).step);
          const choice = /signing in|log in/i.test(text) ? 'needs_login' : /pay|bank/i.test(text) ? 'high_risk' : 'automatic_ok';
          return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: 0.95 } } };
        }
        if (keys.includes('yes') && keys.includes('no')) {
          const choice = /quote was sent|all done/i.test(text) ? 'yes' : 'no';
          return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: /maybe/i.test(text) ? 0.4 : 0.95 } } };
        }
        return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys[0], confidence: 0.95 } } };
      },
    },
  };
}
const jevDown: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };

const def = (): Definition => ({
  name: 'Answer requests', summary: 'When a request arrives, read it, draft a reply for a person to send, and tell the team.',
  trigger: { type: 'new_email', label: 'A request arrives by email' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the request' },
    { id: 's2', type: 'draft', label: 'Send the reply', execution: 'assisted', evidence: ['reply_email'] },
    { id: 's3', type: 'compute', label: 'Work out the totals' },
  ],
});

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, emp: await authenticate(db, e.token), st: storage() };
}
type S = Awaited<ReturnType<typeof setup>>;

async function live(s: S, d: Definition = def()) {
  const workflowId = await createWorkflow(s.admin, 'W');
  const r = await createDraft(s.admin.dal, workflowId, d, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(s.admin.dal, r.versionId!);
  await approve(s.admin, await requestWorkflowActivation(s.admin, r.versionId!));
  await setDryRun(s.admin, workflowId, false);
  return workflowId;
}
const ran: string[] = [];
const ex: Executors = {
  extract: async () => ({ output: 'request read' }), draft: async () => ({ output: 'a reply' }), compute: async () => { ran.push('compute'); return {}; },
};
const startReal = async (s: S, wf: string, thread = THREAD) => startRun(s.admin.dal, wf, { type: 'new_email', thread_key: thread } as { type: string }, ex);

test('a step can say who does it and what proves it; the step kinds are the 11 working ones plus 6 flowchart shapes, and bad modes are refused', () => {
  expect(STEP_TYPES.slice(0, 11)).toEqual(['extract', 'lookup', 'compare', 'compute', 'draft', 'route', 'request_approval', 'send', 'update_record', 'notify', 'log']);
  expect(STEP_TYPES.slice(11)).toEqual(['decision', 'wait', 'repeat', 'subprocess', 'end', 'note']);
  expect(validateDefinition(def(), CTX).ok).toBe(true);
  const bad = (step: object) => validateDefinition({ ...def(), steps: [{ id: 's1', type: 'lookup', label: 'Read it', ...step }] }, CTX);
  expect(bad({ execution: 'manual' })).toMatchObject({ ok: false, problems: [expect.stringContaining('needs the proof')] });
  expect(bad({ execution: 'manual', evidence: ['file'], owner: 'admin', due_in_hours: 48 }).ok).toBe(true);
  for (const x of [{ execution: 'robot' }, { owner: 'boss' }, { due_in_hours: 0 }, { due_in_hours: 9999 }, { execution: 'assisted', evidence: ['telepathy'] }]) expect(bad(x).ok).toBe(false);
  expect(validateDefinition({ ...def(), steps: [{ id: 's1', type: 'run_code', label: 'Do something' }] }, CTX).ok).toBe(false); // a twelfth kind is still refused
});

test('Jev, not the drafting model, decides who does a step: logins and risky steps are never automatic, and no Jev means a person', async () => {
  const s = await setup();
  const calls: string[] = [];
  const d: Definition = { ...def(), steps: [
    { id: 's1', type: 'lookup', label: 'Read the price list', execution: 'automatic' },
    { id: 's2', type: 'lookup', label: 'Read the portal after signing in', execution: 'automatic' }, // the drafter claims automatic; it is ignored
    { id: 's3', type: 'request_approval', label: 'Check it with you' }, { id: 's4', type: 'update_record', label: 'Pay the supplier invoice' },
    { id: 's5', type: 'notify', label: 'Tell the team' }, { id: 's6', type: 'log', label: 'Keep a record' },
  ] };
  const out = await applyExecution(s.admin, jevStub(calls), d);
  expect(out.steps.map((x) => x.execution)).toEqual(['automatic', 'assisted', 'automatic', 'assisted', 'automatic', 'automatic']);
  expect(out.steps[3]).toMatchObject({ owner: 'admin', due_in_hours: 24, evidence: ['record_change'] }); // high risk is an admin's
  expect(out.steps[1]).toMatchObject({ owner: 'employee', evidence: ['confirmation_text'] });
  expect(calls).toEqual(['Read the price list', 'Read the portal after signing in', 'Pay the supplier invoice']); // the platform's own steps are not asked about
  expect(validateDefinition(out, { ...CTX, flags: { whatsapp: false, third_party_send: true } }).ok).toBe(true);

  const down = await applyExecution(s.admin, jevDown, d);
  expect(down.steps.map((x) => x.execution)).toEqual(['assisted', 'assisted', 'automatic', 'assisted', 'automatic', 'automatic']);

  // through the Builder: the drafted workflow is stored with the corrected modes
  const drafter: Drafter = { model: 'stub', promptVersion: 'stub', async draft() { return { definition: { ...def(), steps: [{ id: 's1', type: 'lookup', label: 'Read the portal after signing in', execution: 'automatic' }, { id: 's2', type: 'log', label: 'Keep a record' }] } }; } };
  const r = await buildWorkflow(s.admin, drafter, { request: 'x', jev: jevStub() });
  if (r.status !== 'drafted') throw new Error('not drafted');
  const [v] = await s.admin.dal.find<{ definition: Definition }>('workflow_versions', { id: r.versionId });
  expect(v.definition.steps.map((x) => x.execution)).toEqual(['assisted', 'automatic']);
});

test('an assisted step arrives prepared, pauses the run with one task, and carries on only when proof is given', async () => {
  const s = await setup();
  const wf = await live(s);
  ran.length = 0;
  const run = await startReal(s, wf);
  expect(run.status).toBe('waiting_person');
  const tasks = await s.admin.dal.find<{ id: string; prepared: string; mode: string; owner: string }>('workflow_tasks');
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({ mode: 'assisted', owner: 'employee', prepared: 'request read' }); // what the last step produced is ready for the person
  expect(await s.admin.dal.find('approvals', { run_id: run.runId })).toHaveLength(0);
  expect(ran).toEqual([]); // the step after waits
  const cards = await taskInbox(s.emp);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ label: 'Send the reply', mode: 'assisted', overdue: false, proof: ['a reply you send'] });
  expect(await taskCounts(s.admin.dal)).toEqual({ open: 1, overdue: 0 });

  await expect(completeTask(s.emp, s.st, tasks[0].id, {})).rejects.toThrow('Add a short note or a file');
  await expect(completeTask(s.emp, s.st, tasks[0].id, { text: 'ok' })).rejects.toThrow('Add a short note or a file'); // too short to be proof
  await completeTask(s.emp, s.st, tasks[0].id, { text: 'I sent the reply to the client at 3pm.' }, ex);
  const [t] = await s.admin.dal.find<{ status: string; evidence_ref: string }>('workflow_tasks');
  expect(t.status).toBe('done');
  expect(t.evidence_ref).toMatch(/^source_document:[0-9a-f-]{36}$/); // proof is kept as a source
  expect(ran).toEqual(['compute']); // and the workflow carried on
  expect((await s.admin.dal.find<{ status: string }>('runs', { id: run.runId }))[0].status).toBe('closed');
  await expect(completeTask(s.emp, s.st, tasks[0].id, { text: 'again please' })).rejects.toThrow('already closed');

  // practice mode only describes it
  await setDryRun(s.admin, wf, true);
  const practice = await startReal(s, wf);
  expect(practice.status).toBe('closed');
  expect(practice.steps.find((x) => x.id === 's2')?.output).toEqual({ would: 'Prepared for you, you finish it: Send the reply' });
  expect(await s.admin.dal.find('workflow_tasks')).toHaveLength(1);
});

test('the work is noticed: a matching sent message closes the task by itself, an unsure one asks one yes/no, and Jev down asks a person', async () => {
  const s = await setup();
  const wf = await live(s);
  const box = '00000000-0000-4000-8000-0000000000aa';
  await s.admin.dal.insert('integration_connections', { id: box, provider: 'mailbox', scopes: ['imap.read'] });
  await s.admin.dal.insert('mailboxes', { connection_id: box, auth: 'password', host: 'mail.example.test', port: 993, username: 'me@mail.example.test', folders: ['INBOX', 'Sent'], sent_folders: ['Sent'] });
  let n = 0;
  const reply = async (text: string, thread = THREAD) => {
    const doc = await ingest(s.admin, s.st, { filename: `reply-${++n}.txt`, bytes: Buffer.from(text) });
    await s.admin.dal.insert('mail_messages', { id: crypto.randomUUID(), connection_id: box, provider: 'mail.example.test', folder: 'Sent', uid: n, message_id: `<r${n}@m.test>`, document_id: doc.id, sender: 'me@mail.example.test', thread_key: thread, sent_at: new Date(Date.now() + 5000).toISOString() });
    return doc.id;
  };
  const soon = new Date(Date.now() + 10_000);
  const taskFor = async (runId: string) => (await s.admin.dal.find<{ id: string; status: string; candidate_ref: string | null }>('workflow_tasks', { run_id: runId }))[0];

  // sure: closes by itself and the run carries on
  ran.length = 0;
  const r1 = await startReal(s, wf);
  await reply('Hello, the quote was sent as asked. Regards.');
  expect(await watchTasks(s.admin.dal, s.st, jevStub(), soon, ex)).toEqual({ closed: 1, asked: 0 });
  expect((await taskFor(r1.runId)).status).toBe('done');
  expect(ran).toEqual(['compute']);
  expect((await s.admin.dal.find<{ status: string }>('runs', { id: r1.runId }))[0].status).toBe('closed');
  expect((await listAudit(s.admin.dal) as { action: string; after: { automatic?: boolean } }[]).some((e) => e.action === 'task.done' && e.after.automatic)).toBe(true);

  // an unrelated reply in the same thread does nothing
  const r2 = await startReal(s, wf, '<t2@m.test>');
  await reply('Thanks for your patience, talk soon.', '<t2@m.test>');
  expect(await watchTasks(s.admin.dal, s.st, jevStub(), soon, ex)).toEqual({ closed: 0, asked: 0 });
  expect((await taskFor(r2.runId)).status).toBe('open');

  // unsure: one yes/no
  await reply('Maybe the quote was sent, I think so.', '<t2@m.test>');
  expect(await watchTasks(s.admin.dal, s.st, jevStub(), soon, ex)).toEqual({ closed: 0, asked: 1 });
  const card = (await taskInbox(s.emp))[0];
  expect(card.candidate).toMatch(/^\/sources\//);
  await answerCandidate(s.emp, card.id, false); // "no, not that"
  expect((await taskInbox(s.emp))[0].candidate).toBeNull();
  await expect(answerCandidate(s.emp, card.id, true)).rejects.toThrow('nothing to confirm');
  await watchTasks(s.admin.dal, s.st, jevStub(), soon, ex); // it finds the same one again and asks again
  await answerCandidate(s.emp, card.id, true, ex); // "yes, that is it"
  expect((await taskFor(r2.runId)).status).toBe('done');

  // Jev down: a person decides
  const r3 = await startReal(s, wf, '<t3@m.test>');
  await reply('All done, the quote was sent.', '<t3@m.test>');
  expect(await watchTasks(s.admin.dal, s.st, jevDown, soon, ex)).toEqual({ closed: 0, asked: 1 });
  expect((await taskFor(r3.runId)).candidate_ref).not.toBeNull();
});

test('overdue: the owner is reminded once, then the admin once a day later, inside the platform only', async () => {
  const s = await setup();
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  try {
    const wf = await live(s, { ...def(), steps: [def().steps[0], { ...def().steps[1], due_in_hours: 1 }, def().steps[2]] });
    await startReal(s, wf);
    const due = new Date(Date.now() + 2 * 3_600_000);
    expect((await taskInbox(s.emp, due))[0].overdue).toBe(true);
    expect(await taskCounts(s.admin.dal, due)).toEqual({ open: 1, overdue: 1 });
    expect(await remindOverdue(s.admin.dal, due)).toBe(1);
    expect(await remindOverdue(s.admin.dal, due)).toBe(0); // once
    expect(await remindOverdue(s.admin.dal, new Date(due.getTime() + 25 * 3_600_000))).toBe(1); // then the admin
    expect(await remindOverdue(s.admin.dal, new Date(due.getTime() + 60 * 3_600_000))).toBe(0);
    const actions = (await listAudit(s.admin.dal) as { action: string }[]).map((e) => e.action);
    expect(actions.filter((a) => a === 'task.reminder_owner')).toHaveLength(1);
    expect(actions.filter((a) => a === 'task.reminder_admin')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled(); // nothing left the platform
  } finally { vi.unstubAllGlobals(); }
});

test('only an admin skips or finishes without proof, and always with a reason; employees see only their own tasks; other tenants see nothing', async () => {
  const s = await setup();
  const wf = await live(s, { ...def(), steps: [def().steps[0], { ...def().steps[1], owner: 'admin' }, def().steps[2]] });
  ran.length = 0;
  const run = await startReal(s, wf);
  const [t] = await s.admin.dal.find<{ id: string }>('workflow_tasks');
  expect(await taskInbox(s.emp)).toEqual([]); // meant for an admin
  expect(await taskInbox(s.admin)).toHaveLength(1);
  await expect(completeTask(s.emp, s.st, t.id, { text: 'I did it, honestly.' })).rejects.toThrow('No such task');
  await expect(overrideTask(s.emp, t.id, 'because', 'skipped')).rejects.toThrow(/admin/);
  await expect(overrideTask(s.admin, t.id, '  ', 'skipped')).rejects.toThrow('Say why.');
  const other = await org(await appDb(), 'b@y.test');
  expect(await taskInbox(other.actor)).toEqual([]);
  await expect(overrideTask(other.actor, t.id, 'x', 'skipped')).rejects.toThrow('No such task');

  await overrideTask(s.admin, t.id, 'The client phoned instead.', 'skipped', ex);
  const [done] = await s.admin.dal.find<{ status: string; override_reason: string }>('workflow_tasks');
  expect(done).toMatchObject({ status: 'skipped', override_reason: 'The client phoned instead.' });
  expect(ran).toEqual(['compute']); // the run carries on past a skipped step
  const [r] = await s.admin.dal.find<{ steps: { id: string; status: string }[]; status: string }>('runs', { id: run.runId });
  expect(r.steps.find((x) => x.id === 's2')?.status).toBe('skipped');
  expect(r.status).toBe('closed');
  expect((await listAudit(s.admin.dal) as { action: string; after: { override_reason?: string } }[]).find((e) => e.action === 'task.skipped')?.after.override_reason).toBe('The client phoned instead.');
});

test('the plan and the diagram say who does a step in plain words, with no internal names', () => {
  const d: Definition = { ...def(), steps: [def().steps[0], def().steps[1], { id: 's3', type: 'update_record', label: 'Update the price sheet', execution: 'manual', evidence: ['file'], owner: 'admin' }] };
  const p = plan(d);
  expect(p.you).toEqual(['Send the reply (prepared for you, you finish it)', 'Update the price sheet (you do this step)']);
  expect(p.text).toContain('What you do yourself:');
  expect(diagram(d).nodes.map((n) => n.kind)).toEqual(['Starts when', 'Read', 'Prepared for you, you finish it', 'You do this step']);
  expect(p.text).not.toMatch(/assisted|manual|execution|evidence|_/);
  expect(plan({ ...def(), steps: [def().steps[0]] }).text).not.toContain('What you do yourself'); // nothing extra when there is nothing for a person to do
});
