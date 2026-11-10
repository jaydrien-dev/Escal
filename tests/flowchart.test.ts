import { expect, test } from 'vitest';
import { approve, createWorkflow } from '../approvals/approvals.ts';
import { diagram, plan, validateDefinition, type Context, type Definition } from '../workflows/definition.ts';
import { createDraft, requestWorkflowActivation, resumeRun, sandboxRun, setDryRun, startRun, sweepRuns, type Executors } from '../workflows/engine.ts';
import { appDb, org } from './helpers.ts';

// The flowchart shapes (founder, 7 Nov 2026): a choice between paths, a pause, a repeat, another workflow, an end, a note. The checker refuses
// every path that could skip an approval, and the engine really follows the paths.
const CTX: Context = { connectors: [], flags: { whatsapp: false, third_party_send: true }, workflows: ['Child'] };
const base = (steps: object[], trigger = 'new_email'): Definition => ({ name: 'Handle a request', summary: 'Handle a request.', trigger: { type: trigger as 'new_email', label: 'A message arrives' }, steps }) as Definition;
const say = (r: ReturnType<typeof validateDefinition>) => (r.ok ? '' : r.problems.join(' '));
const c = (id: string, label = `Do ${id}`) => ({ id, type: 'compute', label });

test('the checker accepts sound paths and refuses unreachable steps, backward jumps, unlimited repeats and a path round an approval', () => {
  const branching = base([c('a'), { id: 'd', type: 'decision', label: 'Is it urgent', branches: [{ when: 'it is urgent', to: 'x' }, { when: 'it is not urgent', to: 'y' }] }, c('x'), { id: 'e', type: 'end', label: 'Done for urgent' }, c('y')]);
  expect(say(validateDefinition(branching, CTX))).toBe('');
  expect(say(validateDefinition(base([c('a'), c('b'), { id: 'n', type: 'note', label: 'Remember the cut-off' }]), CTX))).toBe(''); // a note is never "unreached"

  // Not reached: a step after an end that nothing leads to
  expect(say(validateDefinition(base([c('a'), { id: 'e', type: 'end', label: 'Stop' }, c('b')]), CTX))).toContain('never reached');
  // A decision only leads forward
  expect(say(validateDefinition(base([c('a'), { id: 'd', type: 'decision', label: 'Choose', branches: [{ when: 'one', to: 'a' }, { when: 'two', to: 'b' }] }, c('b')]), CTX))).toContain('does not come after');
  // A repeat always has a limit and goes back, never forward
  expect(say(validateDefinition(base([c('a'), { id: 'r', type: 'repeat', label: 'Again', back_to: 'a', every_minutes: 30 }]), CTX))).toContain('limit on how many times');
  expect(say(validateDefinition(base([c('a'), { id: 'r', type: 'repeat', label: 'Again', back_to: 'z', every_minutes: 30, max_times: 3 }]), CTX))).toContain('does not come before');
  expect(say(validateDefinition(base([c('a'), { id: 'r', type: 'repeat', label: 'Again', back_to: 'a', every_minutes: 30, max_times: 3, until: 'the booking is confirmed' }]), CTX))).toBe('');
  // A wait has a sensible time; settings belong to their own kind of step
  expect(say(validateDefinition(base([{ id: 'w', type: 'wait', label: 'Wait', wait_minutes: 0 }]), CTX))).toContain('time to wait');
  expect(say(validateDefinition(base([{ ...c('a'), wait_minutes: 5 }]), CTX))).toContain('only a Wait step has');
  // Calling another workflow needs one that exists
  expect(say(validateDefinition(base([{ id: 'p', type: 'subprocess', label: 'Hand over', calls: 'Child' }]), CTX))).toBe('');
  expect(say(validateDefinition(base([{ id: 'p', type: 'subprocess', label: 'Hand over', calls: 'Nope' }]), CTX))).toContain('does not exist');

  // Nothing is sent or changed on a path that skipped an approval, however the paths are drawn
  const approval = { id: 'ap', type: 'request_approval', label: 'Check it with you' };
  const send = { id: 's', type: 'send', label: 'Email the client' };
  expect(say(validateDefinition(base([c('a'), { id: 'd', type: 'decision', label: 'Choose', branches: [{ when: 'one', to: 'ap' }, { when: 'two', to: 's' }] }, approval, send]), CTX))).toContain('must come before it on every path');
  const bothAsk = base([c('a'), { id: 'd', type: 'decision', label: 'Choose', branches: [{ when: 'one', to: 'ap' }, { when: 'two', to: 'ap2' }] }, approval, { id: 'e1', type: 'end', label: 'Stop here' }, { id: 'ap2', type: 'request_approval', label: 'Check it too' }, send]);
  expect(say(validateDefinition(bothAsk, CTX))).toBe(''); // each path that reaches the send has asked first
});

test('an approval is decided by one admin: a step that promises two or more approvers is refused', () => {
  for (const label of ['Get 2 senior managers to approve', 'Both directors must sign off', 'Committee approval for the change']) {
    expect(say(validateDefinition(base([{ id: 'a', type: 'request_approval', label }]), CTX)), label).toContain('decided by one admin');
  }
  expect(say(validateDefinition(base([{ id: 'a', type: 'request_approval', label: 'Check the booking with you' }]), CTX))).toBe('');
});

test('the plan and the diagram say where each path goes, in plain words', () => {
  const d = base([c('a'), { id: 'd', type: 'decision', label: 'Is it urgent', branches: [{ when: 'it is urgent', to: 'x' }, { when: 'it is not urgent', to: 'y' }] }, c('x'), { id: 'e', type: 'end', label: 'Done for urgent' }, c('y'),
    { id: 'w', type: 'wait', label: 'Give them time', wait_minutes: 90 }, { id: 'r', type: 'repeat', label: 'Check again', back_to: 'y', every_minutes: 1440, max_times: 3, until: 'they have replied' }]);
  const v = validateDefinition(d, CTX);
  if (!v.ok) throw new Error(say(v));
  const text = plan(v.def).text;
  expect(text).toContain('How it flows:');
  expect(text).toContain('If it is urgent, go to step 3.');
  expect(text).toContain('Waits 90 minutes, then carries on.');
  expect(text).toContain('Waits 1 day, then goes back to step 5, at most 3 times, and stops repeating once they have replied.');
  expect(diagram(v.def).nodes.find((n) => n.id === 'd')!.notes).toEqual(['If it is urgent, go to step 3.', 'If it is not urgent, go to step 5.']);
  expect(diagram(v.def).edges).toContainEqual({ from: 'd', to: 'y' });
  expect(diagram(v.def).edges).not.toContainEqual({ from: 'e', to: 'y' }); // nothing runs on from an end
});

// --- the engine really follows them ----------------------------------------------------------
async function setup() {
  const db = await appDb(), { actor: admin } = await org(db);
  return { db, admin };
}
type Admin = Awaited<ReturnType<typeof setup>>['admin'];
async function live(admin: Admin, name: string, d: Definition, real = true) {
  const workflowId = await createWorkflow(admin, name);
  const r = await createDraft(admin.dal, workflowId, d, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(admin.dal, r.versionId!);
  await approve(admin, await requestWorkflowActivation(admin, r.versionId!));
  if (real) await setDryRun(admin, workflowId, false);
  return { workflowId, versionId: r.versionId! };
}
const ran: string[] = [];
const ex = (branch: number | Error = 0): Executors => ({
  compute: async ({ step }) => { ran.push(step.id); return { output: step.id }; },
  notify: async ({ step }) => { ran.push(step.id); return { output: 'told' }; },
  decision: async () => { if (branch instanceof Error) throw branch; return { output: { branch } }; },
});
const trig = { type: 'new_email' };
const ids = (r: { steps: { id: string; status: string }[] }) => r.steps.filter((s) => s.status === 'done').map((s) => s.id);

test('a choice follows the path Jev picked and skips the other; an unsure Jev stops for a person; a test run follows the first path', async () => {
  const { admin } = await setup();
  const d = base([c('a'), { id: 'd', type: 'decision', label: 'Is it urgent', branches: [{ when: 'it is urgent', to: 'x' }, { when: 'it is not urgent', to: 'y' }] }, c('x'), { id: 'e', type: 'end', label: 'Done for urgent' }, c('y')]);
  const wf = await live(admin, 'Paths', d);
  ran.length = 0;
  const second = await startRun(admin.dal, wf.workflowId, trig, ex(1));
  expect(second.status).toBe('closed');
  expect(ids(second)).toEqual(['a', 'd', 'y']); // not x
  ran.length = 0;
  const first = await startRun(admin.dal, wf.workflowId, trig, ex(0));
  expect(first).toMatchObject({ status: 'closed', result: 'ended: Done for urgent' });
  expect(ids(first)).toEqual(['a', 'd', 'x', 'e']);
  const unsure = await startRun(admin.dal, wf.workflowId, trig, ex(new Error('It could not tell which path to take, so a person decides.')));
  expect(unsure.status).toBe('needs_person');
  const test = await sandboxRun(admin.dal, wf.versionId); // no executors: described, following the first path
  expect(test.steps.map((s) => s.id)).toEqual(['a', 'd', 'x', 'e']);
});

test('a wait pauses the run for real and carries on only when its time has come; a sweep does it', async () => {
  const { admin } = await setup();
  const wf = await live(admin, 'Wait', base([c('a'), { id: 'w', type: 'wait', label: 'Give them time', wait_minutes: 60 }, c('b')]));
  ran.length = 0;
  const r = await startRun(admin.dal, wf.workflowId, trig, ex());
  expect(r.status).toBe('waiting_time');
  expect(ran).toEqual(['a']);
  expect((await resumeRun(admin.dal, r.runId, ex(), new Date(Date.now() + 30 * 60_000))).status).toBe('waiting_time'); // too early
  expect(await sweepRuns(admin.dal, ex(), new Date(Date.now() + 30 * 60_000))).toBe(0);
  expect(await sweepRuns(admin.dal, ex(), new Date(Date.now() + 61 * 60_000))).toBe(1);
  expect(ran).toEqual(['a', 'b']);
  const [row] = await admin.dal.find<{ status: string }>('runs', { id: r.runId });
  expect(row.status).toBe('closed');
  // A practice run does not wait for real
  const practice = await live(admin, 'Practice wait', base([c('a'), { id: 'w', type: 'wait', label: 'Give them time', wait_minutes: 60 }, c('b')]), false);
  expect((await startRun(admin.dal, practice.workflowId, trig, ex())).status).toBe('closed');
});

test('a repeat goes back after its pause, at most as many times as it says, then asks a person; it stops early when the condition holds', async () => {
  const { admin } = await setup();
  const d = (until?: string) => base([c('a'), { id: 'r', type: 'repeat', label: 'Check again', back_to: 'a', every_minutes: 30, max_times: 2, ...(until && { until }) }]);
  const wf = await live(admin, 'Repeat', d());
  ran.length = 0;
  let r = await startRun(admin.dal, wf.workflowId, trig, ex());
  let now = Date.now();
  for (let k = 0; k < 2; k++) { expect(r.status).toBe('waiting_time'); now += 31 * 60_000; r = await resumeRun(admin.dal, r.runId, ex(), new Date(now)); }
  expect(r.status).toBe('needs_person');
  expect(r.result).toContain('still not so after 2 tries');
  expect(ran).toEqual(['a', 'a', 'a']); // the first time, and once after each of two pauses; never a fourth

  const early = await live(admin, 'Repeat until', d('the booking is confirmed'));
  const e = await startRun(admin.dal, early.workflowId, trig, ex(0)); // the condition already holds
  expect(e.status).toBe('closed');
});

test('each time round a loop needs a fresh approval before anything is sent or changed', async () => {
  const { admin } = await setup();
  const wf = await live(admin, 'Loop with approval', base([c('a'), { id: 'ap', type: 'request_approval', label: 'Check the update with you' }, { id: 'n', type: 'notify', label: 'Tell the team' }, { id: 'r', type: 'repeat', label: 'Again later', back_to: 'a', every_minutes: 30, max_times: 3 }]));
  ran.length = 0;
  const r1 = await startRun(admin.dal, wf.workflowId, trig, ex());
  expect(r1.status).toBe('waiting_approval');
  const pending = async () => (await admin.dal.find<{ id: string; status: string }>('approvals')).filter((x) => x.status === 'pending');
  await approve(admin, (await pending())[0].id);
  // Nothing pushed the run along: the sweep does it (this was missing: a decided approval never carried the run on)
  expect(await sweepRuns(admin.dal, ex(), new Date())).toBe(1);
  expect(ran).toEqual(['a', 'n']);
  expect(await sweepRuns(admin.dal, ex(), new Date(Date.now() + 31 * 60_000))).toBe(1); // the pause is over: back to the start
  expect(await pending()).toHaveLength(1); // a new card: the old approval does not carry over
  expect(ran).toEqual(['a', 'n', 'a']); // and the team was not told again before it was approved again
});

test('a workflow can run another by name and waits for it; one that cannot run stops the parent for a person', async () => {
  const { admin } = await setup();
  await live(admin, 'Child', base([c('k')], 'manual'));
  const parent = await live(admin, 'Parent', base([c('a'), { id: 'p', type: 'subprocess', label: 'Hand over', calls: 'Child' }, c('b')]));
  ran.length = 0;
  const r = await startRun(admin.dal, parent.workflowId, trig, ex());
  expect(r.status).toBe('closed');
  expect(ran).toEqual(['a', 'k', 'b']);
  // A workflow that exists but was never turned on cannot be run: the parent stops for a person instead of carrying on
  await createWorkflow(admin, 'Ghost');
  const lonely = await live(admin, 'Calls a ghost', base([c('a'), { id: 'p', type: 'subprocess', label: 'Hand over', calls: 'Ghost' }, c('b')]));
  ran.length = 0;
  const stopped = await startRun(admin.dal, lonely.workflowId, trig, ex());
  expect(stopped.status).toBe('needs_person');
  expect(stopped.result).toContain('has not been turned on');
  expect(ran).toEqual(['a']);
});
