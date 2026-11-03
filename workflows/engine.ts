import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { createApproval, getApproval, requestActivation } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled } from '../config/flags.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { changeSummary, diagram, KIND_WORDS, plan, validateDefinition, type Context, type Definition, type Step, type StepType, type Validation } from './definition.ts';

// Cost cap per run: an organisation setting an admin can change (founder, 2 Nov 2026). The default values
// are still TBD, so with nothing set (null) there is no cap. The cost unit is TBD too; executors report it.
export interface Caps { maxModelCallsPerRun: number | null; maxCostPerRun: number | null }
const capsOf = async (dal: TenantDal): Promise<Caps> => {
  const [org] = await dal.find<{ settings: { workflow_caps?: Partial<Caps> } | null }>('organisations');
  return { maxModelCallsPerRun: org?.settings?.workflow_caps?.maxModelCallsPerRun ?? null, maxCostPerRun: org?.settings?.workflow_caps?.maxCostPerRun ?? null };
};

// Admin only (updateOrganisation checks and audits it). null removes a cap.
export async function setWorkflowCaps(a: Actor, caps: Caps): Promise<void> {
  for (const v of Object.values(caps)) if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) fail('a cap must be a number of zero or more, or empty');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, workflow_caps: caps } });
}

const fail = (m: string): never => { throw new AccountError(m); };

// --- Executors: how a step does its work. Supplied by the caller (agents, Session 7). ----------

export interface StepResult { output?: unknown; modelCalls?: number; cost?: number }
export interface StepContext { dal: TenantDal; runId: string; step: Step; inputs: unknown[]; trigger: unknown; sandbox: boolean }
export type Executors = Partial<Record<StepType, (c: StepContext) => Promise<StepResult>>>;

// Run lifecycle (spec 8.2): triggered > extracted > checked > (approved | rejected | escalated) > acted > logged > closed.
const PHASE: Record<StepType, string> = {
  extract: 'extracted', lookup: 'extracted', compare: 'checked', compute: 'checked', draft: 'checked', route: 'checked',
  request_approval: 'checked', send: 'acted', update_record: 'acted', notify: 'acted', log: 'logged',
};
const RANK = ['triggered', 'extracted', 'checked', 'approved', 'rejected', 'escalated', 'acted', 'logged', 'closed'];
const ACTING: StepType[] = ['send', 'update_record', 'notify'];
const MODEL_STEPS: StepType[] = ['extract', 'draft']; // counted as one model call unless the executor says otherwise

interface Rec { id: string; type: StepType; label: string; status: 'done' | 'simulated' | 'waiting' | 'failed' | 'rejected'; output?: unknown; approval_id?: string; reason?: string }
interface RunRow {
  id: string; workflow_version_id: string; trigger: { type: string }; steps: Rec[]; status: string; outputs: unknown;
  sandbox: boolean; dry_run: boolean; model_calls: number; cost: string | number;
}
export type RunResult = { runId: string; status: 'waiting_approval' | 'closed' | 'needs_person'; steps: Rec[]; result?: string };

// What the definition may use: connectors the organisation has authorised, and the feature flags.
export async function validationContext(dal: TenantDal): Promise<Context> {
  const conns = await dal.find<{ provider: string }>('integration_connections', { status: 'connected' });
  return {
    connectors: conns.map((c) => c.provider),
    flags: { whatsapp: await isEnabled(dal, 'whatsapp'), third_party_send: await isEnabled(dal, 'third_party_send') },
  };
}

interface VersionRow { id: string; workflow_id: string; version: number; definition: unknown; status: string; approved_by: string | null }
const versionRow = async (dal: TenantDal, id: string) => (await dal.find<VersionRow>('workflow_versions', { id }))[0] ?? fail('no such version');

async function checked(dal: TenantDal, v: VersionRow): Promise<Definition> {
  const r = await validateDefinition(v.definition, await validationContext(dal));
  return r.ok ? r.def : fail(`This workflow no longer passes the checks: ${r.problems.join(' ')}`);
}

// --- Versions ------------------------------------------------------------------------------

// Stores a new draft version. An invalid definition is refused with plain-English reasons and nothing is stored.
export async function createDraft(
  dal: TenantDal, workflowId: string, input: unknown, createdBy: string, meta: { modelVersion?: string; promptVersion?: string } = {},
): Promise<Validation & { versionId?: string; version?: number }> {
  if ((await dal.find('workflows', { id: workflowId })).length === 0) fail('no such workflow');
  const v = validateDefinition(input, await validationContext(dal));
  if (!v.ok) return v;
  const version = Math.max(0, ...(await dal.find<VersionRow>('workflow_versions', { workflow_id: workflowId })).map((x) => x.version)) + 1;
  const versionId = randomUUID();
  await dal.insert('workflow_versions', { id: versionId, workflow_id: workflowId, version, definition: v.def, created_by: createdBy });
  await appendAudit(dal, {
    actor: createdBy, action: 'workflow.version_created', entity: `workflow:${workflowId}`, after: { version, status: 'draft' },
    workflow_version: versionId, model_version: meta.modelVersion, prompt_version: meta.promptVersion,
  });
  return { ...v, versionId, version };
}

// What the customer sees of a version: plan, step diagram and (against the live version) the change summary.
export async function viewVersion(dal: TenantDal, versionId: string) {
  const v = await versionRow(dal, versionId);
  const def = await checked(dal, v);
  const [wf] = await dal.find<{ active_version_id: string | null }>('workflows', { id: v.workflow_id });
  const live = wf.active_version_id && wf.active_version_id !== v.id ? await versionRow(dal, wf.active_version_id) : undefined;
  return {
    version: v.version, status: v.status, name: def.name, plan: plan(def), diagram: diagram(def),
    changes: live ? changeSummary(live.definition as Definition, def) : null,
  };
}

// Asks an admin to turn a tested draft on. Nothing runs until they approve.
export async function requestWorkflowActivation(a: Actor, versionId: string, now = new Date()): Promise<string> {
  const view = await viewVersion(a.dal, versionId);
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: (await versionRow(a.dal, versionId)).workflow_id });
  const live = wf.active_version_id ? await viewVersion(a.dal, wf.active_version_id) : null;
  return requestActivation(a, versionId, {
    change: `Turn on "${view.name}" (version ${view.version}).${view.changes ? ` What changes: ${view.changes.join('; ')}` : ''}`,
    before: live ? live.plan.text : 'Not running.', after: view.plan.text,
    reason: 'It passed a test run on made-up data. It starts in practice mode.',
  }, now);
}

// One step back to the version that was live before (or any earlier approved version). Admin with MFA.
export async function rollback(a: Actor, workflowId: string, toVersionId?: string): Promise<string> {
  await requireAdmin(a);
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: workflowId });
  if (!wf?.active_version_id) return fail('this workflow has no live version to roll back from');
  const cur = await versionRow(a.dal, wf.active_version_id);
  const all = await a.dal.find<VersionRow>('workflow_versions', { workflow_id: workflowId });
  const target = toVersionId
    ? all.find((x) => x.id === toVersionId)
    : all.filter((x) => x.status === 'retired' && x.version < cur.version).sort((x, y) => y.version - x.version)[0];
  if (!target || target.status !== 'retired') return fail('there is no earlier version to go back to');
  await a.dal.update('workflow_versions', { status: 'retired' }, { id: cur.id });
  await a.dal.update('workflow_versions', { status: 'active' }, { id: target.id });
  await a.dal.update('workflows', { active_version_id: target.id }, { id: workflowId });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'workflow.rolled_back', entity: `workflow:${workflowId}`,
    before: { version: cur.version }, after: { version: target.version }, workflow_version: target.id,
  });
  return target.id;
}

// Practice mode is on for every new workflow. Turning it off is an admin decision on a live workflow.
export async function setDryRun(a: Actor, workflowId: string, dryRun: boolean): Promise<void> {
  await requireAdmin(a);
  const [wf] = await a.dal.find<{ active_version_id: string | null; dry_run: boolean }>('workflows', { id: workflowId });
  if (!wf) return fail('no such workflow');
  if (!dryRun && !wf.active_version_id) fail('turn the workflow on before leaving practice mode');
  await a.dal.update('workflows', { dry_run: dryRun }, { id: workflowId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'workflow.dry_run_changed', entity: `workflow:${workflowId}`, before: { dry_run: wf.dry_run }, after: { dry_run: dryRun } });
}

// --- Running -------------------------------------------------------------------------------

const save = (dal: TenantDal, run: RunRow) =>
  dal.update('runs', { status: run.status, steps: run.steps, outputs: run.outputs ?? null, model_calls: run.model_calls, cost: run.cost }, { id: run.id });
const bump = (run: RunRow, to: string) => { if (RANK.indexOf(to) > RANK.indexOf(run.status)) run.status = to; };

async function newRun(dal: TenantDal, versionId: string, trigger: object, sandbox: boolean, dryRun: boolean): Promise<RunRow> {
  const run: RunRow = { id: randomUUID(), workflow_version_id: versionId, trigger: trigger as { type: string }, steps: [], status: 'triggered', outputs: null, sandbox, dry_run: dryRun, model_calls: 0, cost: 0 };
  await dal.insert('runs', { id: run.id, workflow_version_id: versionId, trigger, sandbox, dry_run: dryRun });
  return run;
}

// A failed step never acts on partial data (spec 8.3): the run stops and a person gets a card with the reason.
async function stop(dal: TenantDal, wfId: string, run: RunRow, step: Step, reason: string): Promise<RunResult> {
  run.steps.push({ id: step.id, type: step.type, label: step.label, status: 'failed', reason });
  run.status = 'escalated';
  run.outputs = { stopped_at: step.label, reason };
  await save(dal, run);
  if (!run.sandbox) {
    await createApproval(dal, {
      workflowId: wfId, workflowVersionId: run.workflow_version_id, runId: run.id, step: step.id, stepType: 'route', createdBy: 'system:engine',
      proposal: {
        change: `A run stopped at "${step.label}" and needs a person: ${reason}`, before: null, after: null,
        source: { type: 'run', ref: `run:${run.id}`, link: `/runs/${run.id}` },
        confidence: { score: 'pending', reason }, suggested_action: 'edit',
      },
    });
  }
  await appendAudit(dal, { actor: 'system:engine', action: 'run.stopped', entity: `run:${run.id}`, after: { step: step.label, reason }, workflow_version: run.workflow_version_id });
  return { runId: run.id, status: 'needs_person', steps: run.steps, result: reason };
}

async function finish(dal: TenantDal, run: RunRow, result: string): Promise<RunResult> {
  run.status = 'closed';
  run.outputs = { result };
  await save(dal, run);
  await appendAudit(dal, { actor: 'system:engine', action: 'run.closed', entity: `run:${run.id}`, after: { result, sandbox: run.sandbox }, workflow_version: run.workflow_version_id });
  return { runId: run.id, status: 'closed', steps: run.steps, result };
}

// Runs the steps from `from`. Stops at an approval step (the run waits), or when a step fails.
async function advance(dal: TenantDal, wfId: string, run: RunRow, def: Definition, ex: Executors, from: number): Promise<RunResult> {
  const out = (id: string) => run.steps.find((r) => r.id === id)?.output;
  const cap = await capsOf(dal);
  for (let i = from; i < def.steps.length; i++) {
    const step = def.steps[i];
    bump(run, PHASE[step.type]);
    const acting = ACTING.includes(step.type);
    if (acting && !run.sandbox && !run.dry_run && !run.steps.some((r) => r.type === 'request_approval' && r.status === 'done')) {
      return stop(dal, wfId, run, step, 'no approval came before this step');
    }
    if (step.type === 'request_approval' && !run.sandbox) {
      const before = run.steps.at(-1)?.output ?? null;
      const approvalId = await createApproval(dal, {
        workflowId: wfId, workflowVersionId: run.workflow_version_id, runId: run.id, step: step.id, stepType: 'request_approval', createdBy: 'system:engine',
        proposal: {
          change: step.label, before: null, after: before, source: { type: 'run', ref: `run:${run.id}`, link: `/runs/${run.id}` },
          confidence: { score: 'pending', reason: 'Produced by the steps of this workflow; not scored yet.' }, suggested_action: 'approve',
        },
      });
      run.steps.push({ id: step.id, type: step.type, label: step.label, status: 'waiting', approval_id: approvalId });
      await save(dal, run);
      return { runId: run.id, status: 'waiting_approval', steps: run.steps };
    }
    const run_ex = ex[step.type];
    // The sandbox changes and approves nothing; practice mode only simulates acting steps.
    if (step.type === 'request_approval' || (run.sandbox ? acting || !run_ex : acting && run.dry_run)) {
      run.steps.push({ id: step.id, type: step.type, label: step.label, status: 'simulated', output: { would: `${KIND_WORDS[step.type]}: ${step.label}` } });
      await save(dal, run);
      continue;
    }
    if (step.type === 'log') {
      await appendAudit(dal, { actor: 'system:engine', action: 'run.logged', entity: `run:${run.id}`, after: { step: step.label }, workflow_version: run.workflow_version_id });
      run.steps.push({ id: step.id, type: step.type, label: step.label, status: 'done' });
      continue;
    }
    if (!run_ex) return stop(dal, wfId, run, step, 'this kind of step is not connected yet');
    if (cap.maxModelCallsPerRun !== null && MODEL_STEPS.includes(step.type) && run.model_calls >= cap.maxModelCallsPerRun) {
      return stop(dal, wfId, run, step, 'the limit on model calls for one run was reached');
    }
    try {
      const inputs = (step.inputs ?? (i ? [def.steps[i - 1].id] : [])).map(out);
      const r = await run_ex({ dal, runId: run.id, step, inputs, trigger: run.trigger, sandbox: run.sandbox });
      run.model_calls += r.modelCalls ?? (MODEL_STEPS.includes(step.type) ? 1 : 0);
      run.cost = Number(run.cost) + (r.cost ?? 0);
      run.steps.push({ id: step.id, type: step.type, label: step.label, status: 'done', output: r.output });
    } catch (e) {
      return stop(dal, wfId, run, step, e instanceof Error ? e.message : 'the step failed');
    }
    if (cap.maxCostPerRun !== null && Number(run.cost) > cap.maxCostPerRun) return stop(dal, wfId, run, step, 'the cost limit for one run was reached');
    await save(dal, run);
  }
  bump(run, 'logged');
  return finish(dal, run, 'completed');
}

// Only an active, still-valid version runs; anything else is refused.
async function runnable(dal: TenantDal, workflowId: string) {
  const [wf] = await dal.find<{ id: string; active_version_id: string | null; dry_run: boolean }>('workflows', { id: workflowId });
  if (!wf) return fail('no such workflow');
  if (!wf.active_version_id) return fail('this workflow has not been turned on yet');
  const v = await versionRow(dal, wf.active_version_id);
  if (v.status !== 'active') fail('this workflow has no live version');
  return { wf, v, def: await checked(dal, v) };
}

export async function startRun(dal: TenantDal, workflowId: string, trigger: { type: string }, ex: Executors = {}): Promise<RunResult> {
  const { wf, v, def } = await runnable(dal, workflowId);
  if (trigger.type !== def.trigger.type) fail('this workflow does not start from that kind of event');
  const run = await newRun(dal, v.id, trigger, false, wf.dry_run);
  await appendAudit(dal, { actor: 'system:engine', action: 'run.started', entity: `run:${run.id}`, after: { dry_run: wf.dry_run }, workflow_version: v.id });
  return advance(dal, workflowId, run, def, ex, 0);
}

// Carries on after an approval step: approved goes on, rejected closes the run, still pending waits.
export async function resumeRun(dal: TenantDal, runId: string, ex: Executors = {}): Promise<RunResult> {
  const [row] = await dal.find<RunRow>('runs', { id: runId });
  if (!row || row.sandbox) return fail('no such run');
  const run: RunRow = { ...row, steps: row.steps };
  const i = run.steps.findIndex((r) => r.status === 'waiting');
  if (i < 0) return fail('this run is not waiting for anything');
  const ap = await getApproval(dal, run.steps[i].approval_id!);
  if (ap.status === 'pending') return { runId, status: 'waiting_approval', steps: run.steps };
  if (ap.status === 'escalated') {
    bump(run, 'escalated');
    await save(dal, run);
    return { runId, status: 'waiting_approval', steps: run.steps };
  }
  if (ap.status === 'rejected') {
    run.steps[i].status = 'rejected';
    run.status = 'rejected';
    return finish(dal, run, 'rejected');
  }
  const v = await versionRow(dal, run.workflow_version_id);
  if (v.status !== 'active') { run.steps[i].status = 'rejected'; return finish(dal, run, 'stopped: this version is no longer live'); }
  run.steps[i] = { ...run.steps[i], status: 'done', output: ap.edited_after ?? ap.proposal.after };
  run.status = 'approved';
  return advance(dal, v.workflow_id, run, await checked(dal, v), ex, i + 1);
}

// Test run on made-up data (spec 7.2). Nothing is changed, sent or approved for real. Read-style steps may use
// executors the caller supplies for synthetic data; every other step is only described.
export async function sandboxRun(dal: TenantDal, versionId: string, ex: Executors = {}): Promise<RunResult> {
  const v = await versionRow(dal, versionId);
  const def = await checked(dal, v);
  const run = await newRun(dal, v.id, { type: def.trigger.type, synthetic: true }, true, true);
  await appendAudit(dal, { actor: 'system:engine', action: 'run.sandbox_started', entity: `run:${run.id}`, workflow_version: v.id });
  return advance(dal, v.workflow_id, run, def, ex, 0);
}
