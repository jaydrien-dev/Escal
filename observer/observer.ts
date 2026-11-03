import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { AgentPausedError, pausedAgents } from '../agents/core.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { requestWorkflowActivation } from '../workflows/engine.ts';
import { appendAudit } from '../audit/audit.ts';
import { plain } from '../workflows/definition.ts';
import { reviseWorkflow, type Drafter } from '../workflows/builder.ts';

// The builder as observer (spec 7.6, D12). It reads what already happened and reports problems in plain English.
// Where a builder-made workflow is involved it also drafts a fix as a NEW draft version through the builder.
// It is a proposer: it has no way to activate, edit a live version, send, or change a record. Putting a fix
// forward is a person's act (`acceptObservation`), and going live is still an admin's approval of the activation.

export const ISSUES = ['repeated_failure', 'low_confidence', 'margin_below_threshold', 'approval_overdue', 'connector_problem', 'heavy_editing', 'correction_rate'] as const;
export type Issue = (typeof ISSUES)[number];

// Every level is an organisation setting an admin sets (master.md: levels are TBD, never guessed). With a level
// unset (null), the check that needs it does not run and `observe` says so. Counts are whole numbers of 1 or more;
// rates are shares above 0 up to 1. min_sample is how many decided approvals (or items) a rate needs before it counts.
export interface Levels { repeated_failures: number | null; low_confidence: number | null; edit_rate: number | null; correction_rate: number | null; min_sample: number | null }
const COUNTS: (keyof Levels)[] = ['repeated_failures', 'low_confidence', 'min_sample'];
const NO_LEVELS: Levels = { repeated_failures: null, low_confidence: null, edit_rate: null, correction_rate: null, min_sample: null };
// Founder, 3 Nov 2026: 2 failures in a row; heavy editing is above 30%. The rest are still TBD. An admin can change or clear any of them.
export const DEFAULT_LEVELS: Levels = { ...NO_LEVELS, repeated_failures: 2, edit_rate: 0.3 };

export async function observerLevels(a: Actor): Promise<Levels> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { observer_levels?: Partial<Levels> };
  return { ...DEFAULT_LEVELS, ...s.observer_levels };
}

// Admin only (updateOrganisation checks and audits it). null removes a level.
export async function setObserverLevels(a: Actor, levels: Partial<Levels>): Promise<void> {
  for (const [k, v] of Object.entries(levels)) {
    if (!(k in NO_LEVELS)) throw new AccountError(`unknown level ${k}`);
    if (v === null) continue;
    const ok = COUNTS.includes(k as keyof Levels) ? Number.isInteger(v) && v >= 1 : typeof v === 'number' && v > 0 && v <= 1;
    if (!ok) throw new AccountError(COUNTS.includes(k as keyof Levels) ? `${k} must be a whole number of 1 or more` : `${k} must be a share above 0, up to 1`);
  }
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, observer_levels: { ...(await observerLevels(a)), ...levels } } });
}

const OBSERVER = 'agent:observer';

// One problem found. evidence is every record id behind it; minFresh is how many of them must be new
// (not in an earlier observation with the same key) before it is reported again.
interface Found { type: Issue; key: string; workflowId?: string; versionId?: string; evidence: string[]; minFresh: number; explanation: string; fixRequest?: string }

interface VersionRow { id: string; workflow_id: string; version: number }
interface RunRow { id: string; created_at: Date; workflow_version_id: string; sandbox: boolean; status: string; outputs: { stopped_at?: string; reason?: string } | null }
interface ApprovalRow { id: string; workflow_id: string; kind: string; status: string; created_by: string; deadline: Date; edited_after: unknown; proposal: { confidence: { score: unknown } } }
const say = (r: unknown) => (typeof r === 'string' && plain(r) ? r : 'a technical problem'); // engine errors can look like code; customers never see that
const pct = (x: number) => `${Math.round(x * 100)}%`;
const times = (n: number) => (n === 1 ? 'once' : `${n} times`);

async function detect(a: Actor, now: Date) {
  const dal = a.dal;
  const lv = await observerLevels(a);
  const org = ((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null };
  const versions = new Map((await dal.find<VersionRow>('workflow_versions')).map((v) => [v.id, v]));
  const wfs = await dal.find<{ id: string; name: string; active_version_id: string | null }>('workflows');
  const name = (id: string) => wfs.find((w) => w.id === id)?.name ?? 'a workflow';
  const found: Found[] = [];
  const notSet: string[] = [];
  const need = (level: unknown, what: string) => { if (level === null) notSet.push(what); return level !== null; };
  const group = <T>(xs: T[], by: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(by(x), [...(m.get(by(x)) ?? []), x]); return m; };
  const live = (wf: string) => wfs.find((w) => w.id === wf)?.active_version_id ?? undefined;

  // Repeated failures: the latest runs of a version (not test runs) that stopped one after another at the same step.
  // A run still waiting for a person is neither a success nor a failure, so it is skipped.
  if (need(lv.repeated_failures, 'repeated failures')) {
    const real = (await dal.find<RunRow>('runs')).filter((r) => !r.sandbox && (r.status === 'closed' || r.outputs?.stopped_at));
    for (const [vid, all] of group(real, (r) => r.workflow_version_id)) {
      const latest = all.sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));
      const step = latest[0].outputs?.stopped_at;
      if (!step) continue; // the latest run did not fail
      const rs: RunRow[] = [];
      for (const r of latest) { if (r.outputs?.stopped_at !== step) break; rs.push(r); }
      if (rs.length < lv.repeated_failures!) continue;
      const v = versions.get(vid)!;
      const reasons = [...new Set(rs.map((r) => say(r.outputs!.reason)))].join('; ');
      const explanation = `"${name(v.workflow_id)}" has stopped ${times(rs.length)} in a row at the step "${step}". Why: ${reasons}.`;
      found.push({ type: 'repeated_failure', key: `failure:${vid}|${step}`, workflowId: v.workflow_id, versionId: v.id, evidence: rs.map((r) => r.id), minFresh: lv.repeated_failures!, explanation,
        fixRequest: `${explanation} Change the workflow so this step no longer stops it.` });
    }
  }

  const approvals = await dal.find<ApprovalRow>('approvals');

  // Repeated low-confidence results from Jev: cards Jev raised with a score, per workflow.
  if (need(lv.low_confidence, 'low-confidence results')) {
    const low = approvals.filter((x) => x.created_by === 'system:jev' && typeof x.proposal.confidence.score === 'number');
    for (const [wf, xs] of group(low, (x) => x.workflow_id)) {
      if (xs.length < lv.low_confidence!) continue;
      const explanation = `Jev was not sure enough ${times(xs.length)} on "${name(wf)}", so a person had to decide each time.`;
      found.push({ type: 'low_confidence', key: `low_confidence:${wf}`, workflowId: wf, versionId: live(wf), evidence: xs.map((x) => x.id), minFresh: lv.low_confidence!, explanation,
        fixRequest: `${explanation} Change the workflow so the unclear cases are asked about earlier or in a clearer way.` });
    }
  }

  // Margin below the organisation's threshold (the same setting the sales agent and the strategy agent use).
  if (need(org.margin_threshold ?? null, 'margin threshold')) {
    const below = (await dal.find<{ id: string; margin: string | number | null; status: string }>('quotes'))
      .filter((q) => ['draft', 'pending_approval', 'approved'].includes(q.status) && q.margin !== null && Number(q.margin) < org.margin_threshold!);
    if (below.length) {
      found.push({ type: 'margin_below_threshold', key: 'margin', evidence: below.map((q) => q.id), minFresh: 1,
        explanation: `${below.length} open quote(s) are below your margin threshold of ${pct(org.margin_threshold!)} over cost. Review the quotes or the prices they rest on.` });
    }
  }

  // Approvals waiting past their deadline (still pending, or escalated and still undecided).
  for (const [wf, xs] of group(approvals.filter((x) => ['pending', 'escalated'].includes(x.status) && new Date(x.deadline) < now), (x) => x.workflow_id)) {
    found.push({ type: 'approval_overdue', key: `overdue:${wf}`, workflowId: wf, evidence: xs.map((x) => x.id), minFresh: 1,
      explanation: `${xs.length} approval(s) for "${name(wf)}" are waiting past their deadline. Someone needs to decide them, or hand them to someone else.` });
  }

  // Connector errors and expired credentials.
  for (const c of await dal.find<{ id: string; provider: string; status: string }>('integration_connections')) {
    if (c.status === 'connected') continue;
    found.push({ type: 'connector_problem', key: `connector:${c.id}`, evidence: [`${c.id}:${c.status}`], minFresh: 1,
      explanation: c.status === 'error' ? `The connection to ${c.provider} is reporting errors, so workflows that use it may fail.`
        : `Access to ${c.provider} was withdrawn or has expired. An admin needs to connect it again before workflows can use it.` });
  }

  // Heavy editing: share of decided approvals where the person changed the proposal.
  if ([need(lv.edit_rate, 'edit rate'), need(lv.min_sample, 'minimum sample')].every(Boolean)) {
    for (const [wf, xs] of group(approvals.filter((x) => x.kind === 'change' && ['approved', 'rejected'].includes(x.status)), (x) => x.workflow_id)) {
      const edited = xs.filter((x) => x.status === 'approved' && x.edited_after !== null);
      if (xs.length < lv.min_sample! || edited.length / xs.length <= lv.edit_rate!) continue;
      const explanation = `Staff changed the result in ${edited.length} of ${xs.length} decisions on "${name(wf)}" (${pct(edited.length / xs.length)}). That usually means the workflow is not doing quite the right thing.`;
      found.push({ type: 'heavy_editing', key: `edits:${wf}`, workflowId: wf, versionId: live(wf), evidence: edited.map((x) => x.id), minFresh: 1, explanation,
        fixRequest: `${explanation} Change the workflow so its result needs fewer changes.` });
    }
  }

  // Rising correction rate on a field (Session 5): corrections as a share of the facts first recorded for that field,
  // for the latest min_sample facts against the ones before. It fires when the latest rate is at the level and above the earlier one.
  if ([need(lv.correction_rate, 'correction rate'), need(lv.min_sample, 'minimum sample')].every(Boolean)) {
    const items = await dal.find<{ id: string; type: string; field: string | null; source_reference: string; created_at: Date }>('memory_items');
    const events = await dal.find<{ id: string; memory_item_id: string }>('correction_events');
    const n = lv.min_sample!;
    for (const f of new Set(items.map((i) => i.field).filter((x): x is string => !!x))) {
      const firsts = items.filter((i) => i.field === f && i.type !== 'document' && !i.source_reference.startsWith('correction:'))
        .sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
      if (firsts.length < 2 * n) continue; // needs a latest window and an earlier one to compare
      const hit = (xs: typeof firsts) => events.filter((e) => xs.some((i) => i.id === e.memory_item_id));
      const recent = firsts.slice(-n), before = firsts.slice(0, -n);
      const latest = hit(recent), rate = latest.length / n, was = hit(before).length / before.length;
      if (rate < lv.correction_rate! || rate <= was) continue;
      found.push({ type: 'correction_rate', key: `corrections:${f}`, evidence: latest.map((e) => e.id), minFresh: 1,
        explanation: `People corrected the "${f}" value in ${latest.length} of the latest ${n} recorded facts (${pct(rate)}), up from ${pct(was)} before. Whatever reads or records this value is getting it wrong more often.` });
    }
  }
  return { found, notSet: [...new Set(notSet)] };
}

export interface Observation { id: string; type: Issue; explanation: string; fix: { version_id: string } | null }

// Looks at everything that has happened for this organisation and records what is new. Each observation is
// audited. A fix is a new draft made by the builder (never a live version) and is reported on the observation.
// A scan that finds nothing new records nothing, so it is safe to run again and again.
export async function observe(a: Actor, drafter: Drafter, now = new Date()): Promise<{ raised: Observation[]; notSet: string[] }> {
  if ((await pausedAgents(a)).includes('observer')) throw new AgentPausedError('The builder observer is paused. An admin can turn it back on.');
  const { found, notSet } = await detect(a, now);
  const before = await a.dal.find<{ key: string; evidence: string[] }>('observations');
  const raised: Observation[] = [];
  for (const f of found) {
    const old = new Set(before.filter((o) => o.key === f.key).flatMap((o) => o.evidence));
    const fresh = f.evidence.filter((e) => !old.has(e));
    if (fresh.length < f.minFresh) continue;

    let fix: Record<string, unknown> | null = null;
    let explanation = f.explanation;
    const hasVersions = f.workflowId && (await a.dal.find('workflow_versions', { workflow_id: f.workflowId })).length > 0;
    if (f.fixRequest && f.workflowId && hasVersions) {
      try {
        // An answer is passed so the builder drafts straight away instead of asking a question.
        const r = await reviseWorkflow(a, drafter, f.workflowId, { request: f.fixRequest, answer: 'Use your best judgement.' });
        if (r.status === 'drafted') fix = { version_id: r.versionId, changes: r.changes, plan: r.plan.text, test_run: r.testRun.status };
        else explanation += ' No draft fix could be made automatically.';
      } catch { explanation += ' No draft fix could be made automatically.'; }
    }
    const id = randomUUID();
    await a.dal.insert('observations', {
      id, workflow_id: f.workflowId ?? null, workflow_version_id: f.versionId ?? null, issue_type: f.type, key: f.key,
      evidence: f.evidence, explanation, proposed_fix: fix,
    });
    await appendAudit(a.dal, {
      actor: OBSERVER, action: 'observation.raised', entity: `observation:${id}`,
      after: { issue_type: f.type, key: f.key, evidence: f.evidence, fix_version_id: fix?.version_id ?? null },
      workflow_version: f.versionId,
      model_version: fix ? drafter.model : undefined, prompt_version: fix ? drafter.promptVersion : undefined,
    });
    raised.push({ id, type: f.type, explanation, fix: fix ? { version_id: fix.version_id as string } : null });
  }
  return { raised, notSet };
}

interface ObsRow { id: string; status: string; proposed_fix: { version_id?: string } | null }
const open = async (a: Actor, id: string): Promise<ObsRow> => {
  const [o] = await a.dal.find<ObsRow>('observations', { id });
  if (!o || o.status !== 'proposed') throw new AccountError('no open observation with that id');
  return o;
};

// A person takes the fix forward: the draft is put up for activation, which an admin still has to approve.
// An observation with no fix is just acknowledged. Returns the activation approval, if there was one.
export async function acceptObservation(a: Actor, id: string, now = new Date()): Promise<string | null> {
  const o = await open(a, id);
  const approvalId = o.proposed_fix?.version_id ? await requestWorkflowActivation(a, o.proposed_fix.version_id, now) : null;
  if (!(await a.dal.update('observations', { status: 'accepted' }, { id, status: 'proposed' }))) throw new AccountError('this observation was already decided');
  await appendAudit(a.dal, { actor: a.profileId, action: 'observation.accepted', entity: `observation:${id}`, after: { activation_approval: approvalId } });
  return approvalId;
}

export async function dismissObservation(a: Actor, id: string, reason?: string): Promise<void> {
  await open(a, id);
  if (!(await a.dal.update('observations', { status: 'dismissed' }, { id, status: 'proposed' }))) throw new AccountError('this observation was already decided');
  await appendAudit(a.dal, { actor: a.profileId, action: 'observation.dismissed', entity: `observation:${id}`, after: { reason: reason ?? null } });
}
