import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { BY_HAND_OFFER_AFTER, DIFFERENCE_ASK_AFTER, mayAsk, NONE_SEEN_AFTER_HOURS } from '../config/asks.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { isAgentWorkflow } from './design.ts';
import { askNext } from './evidence.ts';
import { mayRunAutomatically } from './usage.ts';
import { shadowRun, type Executors, type RunResult } from './engine.ts';

// Shadow mode (Session 13C, spec 7.7). A version runs beside the people on real triggers. It works out what it would do and records
// that here; nothing is sent, changed or put on an approval card (see shadowRun). When the person's own action is seen later, a Jev
// classification says whether it matches. A difference becomes one tap in the Inbox. Nothing here scores or names a person: no
// table or view in this file carries a profile or a mailbox, and no number is broken down by one.

type Settings = { versions: string[]; off: string[]; since: string | null; waitHours: number | null };
const settingsOf = async (dal: TenantDal): Promise<Settings> => {
  const [org] = await dal.find<{ settings: Record<string, unknown> | null }>('organisations');
  const s = org?.settings ?? {};
  return { versions: (s.shadow_versions as string[] | undefined) ?? [], off: (s.shadow_off as string[] | undefined) ?? [], since: (s.shadow_since as string | undefined) ?? null, waitHours: (s.shadow_wait_hours as number | undefined) ?? null };
};
const system = (dal: TenantDal) => ({ dal, profileId: 'system:shadow', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

// Admin only. Shadowing is practice mode on real triggers, so the workflow must still be in practice mode.
export async function setShadow(a: Actor, versionId: string, on: boolean): Promise<void> {
  await requireAdmin(a);
  const [v] = await a.dal.find<{ workflow_id: string; status: string }>('workflow_versions', { id: versionId });
  if (!v || v.status === 'retired') throw new AccountError('No such version.');
  const [wf] = await a.dal.find<{ dry_run: boolean }>('workflows', { id: v.workflow_id });
  if (on && !wf.dry_run) throw new AccountError('Run it beside your people only while the workflow is in practice mode.');
  const cur = await settingsOf(a.dal);
  const versions = on ? [...new Set([...cur.versions, versionId])] : cur.versions.filter((x) => x !== versionId);
  const off = on ? cur.off.filter((x) => x !== versionId) : [...new Set([...cur.off, versionId])];
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, shadow_versions: versions, shadow_off: off, shadow_since: cur.since ?? new Date().toISOString() } });
  await appendAudit(a.dal, { actor: a.profileId, action: on ? 'workflow.shadow_on' : 'workflow.shadow_off', entity: `workflow_version:${versionId}`, workflow_version: versionId });
}

// Nobody switches shadow mode on (the laziness rule). Every workflow's newest draft, and its live version while it is in practice
// mode, run beside the people from the moment they exist. An admin can still switch one off (setShadow), and can name others.
async function shadowVersions(dal: TenantDal): Promise<string[]> {
  const s = await settingsOf(dal);
  const auto: string[] = [];
  for (const w of await dal.find<{ id: string; name: string; dry_run: boolean; active_version_id: string | null }>('workflows')) {
    if (isAgentWorkflow(w.name)) continue;
    const vs = await dal.find<{ id: string; status: string; version: number }>('workflow_versions', { workflow_id: w.id });
    const draft = vs.filter((v) => v.status === 'draft').sort((x, y) => y.version - x.version)[0];
    if (draft) auto.push(draft.id);
    if (w.active_version_id && w.dry_run) auto.push(w.active_version_id);
  }
  return [...new Set([...s.versions, ...auto])].filter((v) => !s.off.includes(v));
}
// Mail from before the first version started shadowing is never judged, so the start is remembered the first time there is one.
async function ensureSince(dal: TenantDal, s: Settings): Promise<string> {
  if (s.since) return s.since;
  const since = new Date().toISOString();
  const [org] = await dal.find<{ id: string; settings: Record<string, unknown> | null }>('organisations');
  if (org) await dal.update('organisations', { settings: { ...(org.settings ?? {}), shadow_since: since } }, { id: org.id });
  return since;
}

// How long to wait for a human action before "none seen" is an open decision (master.md): unset, nothing is ever marked none seen.
export async function setShadowWait(a: Actor, hours: number | null): Promise<void> {
  await requireAdmin(a);
  if (hours !== null && !(Number.isFinite(hours) && hours > 0)) throw new AccountError('Enter a number of hours above zero, or leave it empty.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, shadow_wait_hours: hours } });
}

// Plain lines for the comparison and the card: what each step would have done.
const proposalOf = (r: RunResult) => {
  const steps = r.steps.map((s) => ({ label: s.label, text: s.reason ?? ((s.output as { would?: string } | undefined)?.would ?? (s.output === undefined ? '' : typeof s.output === 'string' ? s.output : JSON.stringify(s.output))).slice(0, 500) }));
  return { steps, text: steps.map((s) => (s.text ? `${s.label}: ${s.text}` : s.label)).join('\n') };
};

// Called for each new message that arrives in a folder people receive in. One shadow run per version per thread. A problem here
// must never stop mail from being read, so it is audited (plain text only) and the message goes on.
export async function triggerShadows(dal: TenantDal, trigger: { type: string; thread_key: string; document_id: string }, ex?: Executors): Promise<void> {
  if (!(await mayRunAutomatically(dal))) return; // the daily ceiling
  for (const versionId of await shadowVersions(dal)) {
    try {
      await ensureSince(dal, await settingsOf(dal));
      const [v] = await dal.find<{ status: string; definition: { trigger: { type: string } } }>('workflow_versions', { id: versionId });
      if (!v || v.status === 'retired' || v.definition.trigger.type !== trigger.type) continue;
      if ((await dal.find('shadow_runs', { workflow_version_id: versionId, thread_key: trigger.thread_key })).length) continue;
      const r = await shadowRun(dal, versionId, trigger, ex);
      await dal.insert('shadow_runs', { id: randomUUID(), workflow_version_id: versionId, run_id: r.runId, thread_key: trigger.thread_key, proposal: proposalOf(r) });
    } catch (e) {
      await appendAudit(dal, { actor: 'system:shadow', action: 'shadow.failed', entity: `workflow_version:${versionId}`, after: { reason: e instanceof AccountError ? e.message : 'The run beside your people could not be worked out.' } });
    }
  }
}

// --- Comparing with what a person did -----------------------------------------------------------------------------------------

export const COMPARE: JevQuestion = {
  type: 'choice', instructions: 'Did the person do what the workflow proposed, in substance?',
  criteria: { same: 'The person did what the proposal says, or something that comes to the same thing', different: 'The person did something different from the proposal' },
};
type Run = { id: string; thread_key: string; proposal: { text: string }; status: string; created_at: Date | string };
const card = (dal: TenantDal, kind: string, refId: string, detail: object) => dal.insert('inbox_items', { id: randomUUID(), kind, ref_id: refId, detail });

// The words go to Jev but not into its record or the log: only that a comparison was made.
async function compare(dal: TenantDal, jev: Jev, run: Run, action: { ref: string; kind: string; text: string }): Promise<void> {
  const d = await decide(system(dal), jev, 'classification', COMPARE, { proposal: run.proposal.text.slice(0, 1500), action: action.text.slice(0, 1500) }, { shadow_run: run.id, action_kind: action.kind });
  // Jev down or unsure: nothing is guessed. A person decides, with all four answers open.
  const status = d.ok ? d.label : 'undecided';
  if (!(await dal.update('shadow_runs', { status, human_ref: action.ref, compared_at: new Date().toISOString() }, { id: run.id, status: run.status }))) return;
  // No question here. A difference is only worth asking about once it repeats (ensureDifferenceCard, called after each scan).
}

// Looks at what people sent since shadow mode went on. A sent message in the same thread as a waiting run is compared with it. One
// in a thread with no run at all was done by hand: it is recorded and one question is asked. Then runs that waited long enough
// are marked none seen. Reads only mail already ingested, from the folders an admin chose as sent.
export async function scanShadow(dal: TenantDal, st: Storage, jev: Jev, now = new Date()): Promise<{ compared: number; byHand: number; noneSeen: number }> {
  const s = await settingsOf(dal), out = { compared: 0, byHand: 0, noneSeen: 0 };
  if (!(await shadowVersions(dal)).length) return out;
  const since = new Date(await ensureSince(dal, s)).getTime();
  const realRuns = (await dal.find<{ trigger: { thread_key?: string }; sandbox: boolean }>('runs')).filter((r) => !r.sandbox); // ponytail: read in full; index when a tenant has many runs
  for (const box of await dal.find<{ connection_id: string; sent_folders: string[] }>('mailboxes')) {
    if (!box.sent_folders.length) continue;
    const all = await dal.find<{ folder: string; document_id: string; message_id: string; thread_key: string | null; sent_at: Date | string }>('mail_messages', { connection_id: box.connection_id });
    const sent = all.filter((m) => box.sent_folders.includes(m.folder) && new Date(m.sent_at).getTime() >= since);
    // A reply to mail that arrived before shadow mode went on (or that was never read) has no run by nature: it is not "done by hand".
    const startedBefore = (m: { message_id: string; thread_key: string | null }) => {
      if (m.thread_key === m.message_id) return false; // it starts its own thread
      const root = all.find((x) => x.message_id === m.thread_key);
      return !root || new Date(root.sent_at).getTime() < since;
    };
    for (const m of sent) {
      const ref = `source_document:${m.document_id}`;
      if ((await dal.find('shadow_runs', { human_ref: ref })).length || (await dal.find('done_by_hand', { source_ref: ref })).length || !m.thread_key) continue;
      const runs = await dal.find<Run>('shadow_runs', { thread_key: m.thread_key });
      const open = runs.filter((r) => r.status === 'waiting' || r.status === 'none_seen');
      if (open.length) {
        const [doc] = await dal.find<{ type: string; file_path: string }>('source_documents', { id: m.document_id });
        const text = sourceOf(doc, await readFile(join(st.root, doc.file_path))).text ?? '';
        for (const r of open) { await compare(dal, jev, r, { ref, kind: 'message', text }); out.compared++; }
      } else if (!runs.length && !startedBefore(m) && !realRuns.some((r) => r.trigger.thread_key === m.thread_key)) {
        const id = randomUUID();
        await dal.insert('done_by_hand', { id, source_ref: ref, thread_key: m.thread_key }); // silent: nothing is asked until there is a pattern (ensureByHandOffer)
        await appendAudit(dal, { actor: 'system:shadow', action: 'shadow.done_by_hand', entity: `done_by_hand:${id}`, source: ref });
        out.byHand++;
      }
    }
  }
  {
    const wait = s.waitHours ?? NONE_SEEN_AFTER_HOURS;
    for (const r of await dal.find<Run>('shadow_runs', { status: 'waiting' })) {
      if (new Date(r.created_at).getTime() + wait * 3_600_000 <= now.getTime() && await dal.update('shadow_runs', { status: 'none_seen', compared_at: now.toISOString() }, { id: r.id, status: 'waiting' })) out.noneSeen++;
    }
  }
  await ensureDifferenceCard(dal);
  await ensureByHandOffer(dal);
  // step questions the daily cap held back resume the next day
  for (const w of await dal.find<{ id: string; name: string }>('workflows')) if (!isAgentWorkflow(w.name)) for (const v of await dal.find<{ id: string; status: string }>('workflow_versions', { workflow_id: w.id })) if (v.status === 'draft') await askNext(dal, v.id);
  return out;
}

// --- Questions, kept few -------------------------------------------------------------------------------------------------------
// At most one open card of each kind, only when it is worth a person's time, and never past the daily cap (config/asks.ts).

// A difference becomes a question only when it has repeated. One card stands for all of them: "N times it differed".
async function ensureDifferenceCard(dal: TenantDal): Promise<void> {
  const pending = (await dal.find<Run & { human_ref: string | null; resolution: string | null }>('shadow_runs')).filter((r) => (r.status === 'different' || r.status === 'undecided') && !r.resolution);
  if (pending.length < DIFFERENCE_ASK_AFTER || (await dal.find('inbox_items', { kind: 'shadow_difference', status: 'open' })).length || !(await mayAsk(dal))) return;
  const latest = [...pending].sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at))[0];
  await card(dal, 'shadow_difference', latest.id, { change: `The workflow and your people did this differently ${pending.length} times. Which way is right?`, count: pending.length, source: latest.human_ref, undecided: pending.some((r) => r.status === 'undecided') });
}

// Work done by hand is silent. After a few, one offer: "want me to prepare these?".
async function ensureByHandOffer(dal: TenantDal): Promise<void> {
  const fresh = (await dal.find<{ id: string; normal: string | null }>('done_by_hand')).filter((r) => r.normal === null);
  if (fresh.length < BY_HAND_OFFER_AFTER || (await dal.find('inbox_items', { kind: 'done_by_hand', status: 'open' })).length || !(await mayAsk(dal))) return;
  await card(dal, 'done_by_hand', fresh[0].id, { change: `You did ${fresh.length} things by hand lately, without the workflow. Want me to prepare them for you?`, count: fresh.length });
}

// Mine is right, Theirs is right, Both are fine: one answer for every repeat it stands for. A comparison Jev could not make also
// has "Same". Stored with the runs. Admins answer.
export async function answerShadow(a: Actor, inboxId: string, answer: string): Promise<void> {
  await requireAdmin(a);
  const [c] = await a.dal.find<{ ref_id: string; detail: { undecided?: boolean } }>('inbox_items', { id: inboxId, kind: 'shadow_difference', status: 'open' });
  if (!c) throw new AccountError('This was already answered.');
  if (!['mine', 'theirs', 'both', ...(c.detail.undecided ? ['same'] : [])].includes(answer)) throw new AccountError('Choose one of the answers shown.');
  if (!(await a.dal.update('inbox_items', { status: 'resolved', resolution: answer, decided_by: a.profileId, decided_at: new Date().toISOString() }, { id: inboxId, status: 'open' }))) throw new AccountError('This was already answered.');
  const pending = (await a.dal.find<Run & { resolution: string | null }>('shadow_runs')).filter((r) => (r.status === 'different' || r.status === 'undecided') && !r.resolution);
  for (const r of pending) {
    if (answer === 'same') { if (r.status === 'undecided') await a.dal.update('shadow_runs', { status: 'same', resolution: 'same', compared_at: new Date().toISOString() }, { id: r.id }); continue; }
    await a.dal.update('shadow_runs', { status: 'different', resolution: answer, compared_at: new Date().toISOString() }, { id: r.id });
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'shadow.answered', entity: `shadow_card:${inboxId}`, after: { answer, runs: pending.length } });
}

// Yes: prepare these for me. No: leave them. Either way these are counted once and the next offer waits for a new pattern.
export async function answerByHand(a: Actor, inboxId: string, take: string): Promise<void> {
  await requireAdmin(a);
  const [c] = await a.dal.find<{ ref_id: string }>('inbox_items', { id: inboxId, kind: 'done_by_hand', status: 'open' });
  if (!c) throw new AccountError('This was already answered.');
  if (take !== 'yes' && take !== 'no') throw new AccountError('Choose Yes or No.');
  if (!(await a.dal.update('inbox_items', { status: 'resolved', resolution: take, decided_by: a.profileId, decided_at: new Date().toISOString() }, { id: inboxId, status: 'open' }))) throw new AccountError('This was already answered.');
  const fresh = (await a.dal.find<{ id: string; normal: string | null }>('done_by_hand')).filter((r) => r.normal === null);
  for (const r of fresh) await a.dal.update('done_by_hand', { normal: take }, { id: r.id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'shadow.by_hand_answered', entity: `done_by_hand_offer:${inboxId}`, after: { take, count: fresh.length } });
}

export interface WorkCard { options?: { value: string; label: string }[]; id: string; kind: string; change: string; evidence: string | null; mine: string | null; source: string | null; undecided: boolean; steps: { id: string; label: string; evidence: string | null }[]; more: number }

// The cards these three flows put in the Inbox. Admins only.
export async function workInbox(a: Actor): Promise<WorkCard[]> {
  if (a.role !== 'admin') return [];
  const rows = await a.dal.find<{ id: string; kind: string; ref_id: string; detail: { options?: { value: string; label: string }[]; change: string; evidence?: string | null; source?: string | null; undecided?: boolean; steps?: { id: string; label: string; evidence: string | null }[]; more?: number } }>('inbox_items', { status: 'open' });
  const out: WorkCard[] = [];
  for (const r of rows.filter((x) => ['step_question', 'shadow_difference', 'done_by_hand', 'job_question'].includes(x.kind))) {
    const [run] = r.kind === 'shadow_difference' ? await a.dal.find<Run>('shadow_runs', { id: r.ref_id }) : [];
    out.push({ options: r.detail.options, id: r.id, kind: r.kind, change: r.detail.change, evidence: r.detail.evidence ?? null, mine: run?.proposal.text ?? null, source: r.detail.source?.replace(/^source_document:/, '/sources/') ?? null, undecided: !!r.detail.undecided, steps: r.detail.steps ?? [], more: r.detail.more ?? 0 });
  }
  return out;
}

// --- The report: totals only --------------------------------------------------------------------------------------------------------

export interface ShadowReport { runs: number; same: number; different: number; noneSeen: number; waiting: number; undecided: number; matchRate: number | null; byHand: number; coverage: number | null }

// No threshold is set for "ready" (open decision). Match rate = same out of those compared (same + different). Coverage = outcomes
// a run was behind, out of all outcomes seen. Both are totals for the whole organisation; there is no per-person form of either.
export async function shadowReport(a: Actor): Promise<ShadowReport> {
  await requireAdmin(a);
  const runs = await a.dal.find<{ status: string }>('shadow_runs');
  const n = (st: string) => runs.filter((r) => r.status === st).length;
  const same = n('same'), different = n('different'), undecided = n('undecided'), byHand = (await a.dal.find('done_by_hand')).length;
  const behind = same + different + undecided;
  return {
    runs: runs.length, same, different, noneSeen: n('none_seen'), waiting: n('waiting'), undecided,
    matchRate: same + different ? same / (same + different) : null, byHand, coverage: behind + byHand ? behind / (behind + byHand) : null,
  };
}
