import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { REMIND_ADMIN_AFTER_HOURS } from '../config/asks.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';
import { ingest } from '../ingestion/ingest.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Step } from './definition.ts';
import { resumeRun, type Executors } from './engine.ts';

// Tasks (Session 13D, spec 7.7). A step that is assisted or manual becomes a task. The run waits; the agent has prepared what it can;
// the task closes by itself when the platform sees the work done, and otherwise only with proof. Nothing here is sent to anyone
// outside, and nothing is broken down by person: a task has a role (admin or employee), never a name.

export interface TaskRow {
  id: string; run_id: string; step_id: string; label: string; mode: 'assisted' | 'manual'; owner: 'admin' | 'employee'; due_at: Date | string;
  evidence_kinds: string[]; prepared: string | null; status: 'open' | 'done' | 'skipped'; evidence_ref: string | null; candidate_ref: string | null;
  reminded_owner_at: Date | string | null; reminded_admin_at: Date | string | null; created_at: Date | string;
}

export const EVIDENCE_WORDS: Record<string, string> = {
  reply_email: 'a reply you send', file: 'a file', photo: 'a photo', confirmation_text: 'a short note that it is done', record_change: 'a change to a record',
};

const clip = (v: unknown) => (v === undefined || v === null ? null : (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 2000));

// Called by the engine when a real run reaches an assisted or manual step.
export async function createTask(dal: TenantDal, run: { id: string }, step: Step, previous: unknown, now = new Date()): Promise<string> {
  const id = randomUUID();
  await dal.insert('workflow_tasks', {
    id, run_id: run.id, step_id: step.id, label: step.label, mode: step.execution === 'manual' ? 'manual' : 'assisted', owner: step.owner ?? 'employee',
    due_at: new Date(now.getTime() + (step.due_in_hours ?? 24) * 3_600_000).toISOString(), evidence_kinds: step.evidence ?? ['confirmation_text'], prepared: clip(previous),
  });
  await appendAudit(dal, { actor: 'system:engine', action: 'task.created', entity: `task:${id}`, after: { run: run.id, step: step.label, mode: step.execution, owner: step.owner ?? 'employee' } });
  return id;
}

export interface TaskCard {
  id: string; label: string; mode: 'assisted' | 'manual'; owner: string; due: Date | string; overdue: boolean; prepared: string | null; proof: string[];
  candidate: string | null; reminded: boolean;
}

const mine = (a: Actor, t: TaskRow) => a.role === 'admin' || t.owner === 'employee';

// What waits for this person: an admin sees every open task, an employee the ones meant for employees.
export async function taskInbox(a: Actor, now = new Date()): Promise<TaskCard[]> {
  return (await a.dal.find<TaskRow>('workflow_tasks', { status: 'open' })).filter((t) => mine(a, t)).sort((x, y) => +new Date(x.due_at) - +new Date(y.due_at)).map((t) => ({
    id: t.id, label: t.label, mode: t.mode, owner: t.owner, due: t.due_at, overdue: new Date(t.due_at) < now, prepared: t.prepared,
    proof: t.evidence_kinds.map((k) => EVIDENCE_WORDS[k] ?? k), candidate: t.candidate_ref?.replace(/^source_document:/, '/sources/') ?? null, reminded: !!t.reminded_owner_at,
  }));
}

// Totals only, for the quiet line on the Business page.
export async function taskCounts(dal: TenantDal, now = new Date()): Promise<{ open: number; overdue: number }> {
  const open = await dal.find<TaskRow>('workflow_tasks', { status: 'open' });
  return { open: open.length, overdue: open.filter((t) => new Date(t.due_at) < now).length };
}

const load = async (a: Actor, id: string): Promise<TaskRow> => {
  const [t] = await a.dal.find<TaskRow>('workflow_tasks', { id });
  if (!t || !mine(a, t)) throw new AccountError('No such task.');
  if (t.status !== 'open') throw new AccountError('This task is already closed.');
  return t;
};

async function close(dal: TenantDal, t: TaskRow, status: 'done' | 'skipped', ref: string | null, by: string, extra: { override_reason?: string; automatic?: boolean } = {}, ex?: Executors): Promise<void> {
  if (!(await dal.update('workflow_tasks', { status, evidence_ref: ref, closed_by: by, closed_at: new Date().toISOString(), ...(extra.override_reason ? { override_reason: extra.override_reason } : {}) }, { id: t.id, status: 'open' }))) throw new AccountError('This task is already closed.');
  await appendAudit(dal, { actor: by, action: status === 'done' ? 'task.done' : 'task.skipped', entity: `task:${t.id}`, after: { step: t.label, evidence: ref, ...extra }, source: ref ?? undefined });
  await resumeRun(dal, t.run_id, ex); // the workflow carries on
}

// The fallback when the platform did not notice: the person says it is done and gives proof. A note or a file; either is kept as a
// source document so the proof can be opened later. No proof, no done.
export async function completeTask(a: Actor, st: Storage, id: string, proof: { text?: string; file?: { filename: string; bytes: Buffer } }, ex?: Executors): Promise<void> {
  const t = await load(a, id);
  const text = proof.text?.trim();
  if (!proof.file && (!text || text.length < 3)) throw new AccountError('Add a short note or a file that shows it is done.');
  const doc = await ingest(a, st, proof.file ?? { filename: 'confirmation.txt', bytes: Buffer.from(text!, 'utf8') });
  await close(a.dal, t, 'done', `source_document:${doc.id}`, a.profileId, {}, ex);
}

// Admin only, with a reason: finish without proof, or skip the step. Both are audited with the reason.
export async function overrideTask(a: Actor, id: string, reason: string, how: 'done' | 'skipped', ex?: Executors): Promise<void> {
  await requireAdmin(a);
  const t = await load(a, id);
  if (!reason.trim()) throw new AccountError('Say why.');
  await close(a.dal, t, how, `override:${how}`, a.profileId, { override_reason: reason.trim().slice(0, 500) }, ex);
}

// The person answers "is this it?" for a message or file the platform found but was not sure about.
export async function answerCandidate(a: Actor, id: string, yes: boolean, ex?: Executors): Promise<void> {
  const t = await load(a, id);
  if (!t.candidate_ref) throw new AccountError('There is nothing to confirm.');
  if (!yes) { await a.dal.update('workflow_tasks', { candidate_ref: null }, { id }); return; }
  await close(a.dal, t, 'done', t.candidate_ref, a.profileId, {}, ex);
}

// --- Closing by itself ----------------------------------------------------------------------------------------------------------

export const CONFIRMS: JevQuestion = {
  type: 'choice', instructions: 'Does this show that the step was done?',
  criteria: { yes: 'This shows the step was done', no: 'This does not show the step was done' },
};

// Looks for the work being done, in what is already read: for a reply, a message sent in the same thread since the task began; for a
// file, a document that arrived since. Jev says whether it shows the step was done. Sure yes: the task closes and the workflow goes on.
// Unsure or Jev down: the task keeps that item as a candidate and the card asks one yes/no. Then reminders (inside the platform only).
// ponytail: the five newest candidates per task; index when a tenant has many tasks.
export async function watchTasks(dal: TenantDal, st: Storage, jev: Jev, now = new Date(), ex?: Executors): Promise<{ closed: number; asked: number }> {
  const out = { closed: 0, asked: 0 };
  for (const t of await dal.find<TaskRow>('workflow_tasks', { status: 'open' })) {
    if (t.candidate_ref) continue; // waiting for a person's yes or no
    const [run] = await dal.find<{ trigger: { thread_key?: string } }>('runs', { id: t.run_id });
    const since = new Date(t.created_at).getTime();
    const candidates: { ref: string; docId: string }[] = [];
    if (t.evidence_kinds.includes('reply_email') && run?.trigger.thread_key) {
      const sent = (await dal.find<{ thread_key: string | null; document_id: string; sent_at: Date | string; folder: string; connection_id: string }>('mail_messages'))
        .filter((m) => m.thread_key === run.trigger.thread_key && new Date(m.sent_at).getTime() >= since);
      const boxes = await dal.find<{ connection_id: string; sent_folders: string[] }>('mailboxes');
      for (const m of sent.filter((x) => boxes.some((b) => b.connection_id === x.connection_id && b.sent_folders.includes(x.folder))).slice(-5)) candidates.push({ ref: `source_document:${m.document_id}`, docId: m.document_id });
    }
    if (t.evidence_kinds.includes('file')) {
      for (const d of (await dal.find<{ id: string; type: string; created_at: Date | string; duplicate_of: string | null }>('source_documents')).filter((x) => x.type !== 'eml' && !x.duplicate_of && new Date(x.created_at).getTime() >= since).slice(-5)) candidates.push({ ref: `source_document:${d.id}`, docId: d.id });
    }
    for (const c of candidates) {
      const [doc] = await dal.find<{ type: string; file_path: string }>('source_documents', { id: c.docId });
      if (!doc) continue;
      const text = sourceOf(doc, await readFile(join(st.root, doc.file_path))).text?.slice(0, 1500) ?? '';
      const sys = { dal, profileId: 'system:tasks', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor;
      const d = await decide(sys, jev, 'classification', CONFIRMS, { step: t.label, text }, { task: t.id });
      if (d.ok && d.label === 'yes') { await close(dal, t, 'done', c.ref, 'system:tasks', { automatic: true }, ex); out.closed++; break; }
      if (!d.ok) { await dal.update('workflow_tasks', { candidate_ref: c.ref }, { id: t.id }); out.asked++; break; }
    }
  }
  await remindOverdue(dal, now);
  return out;
}

// Overdue: the owner is reminded once, then the admin once, a day later. "Reminded" is an audit entry and a mark on the card: it is
// what the digest (Session 13F) lists. Nothing is sent to anyone outside the platform.
export async function remindOverdue(dal: TenantDal, now = new Date()): Promise<number> {
  let n = 0;
  for (const t of await dal.find<TaskRow>('workflow_tasks', { status: 'open' })) {
    if (new Date(t.due_at) >= now) continue;
    if (!t.reminded_owner_at) { await dal.update('workflow_tasks', { reminded_owner_at: now.toISOString() }, { id: t.id }); await appendAudit(dal, { actor: 'system:tasks', action: 'task.reminder_owner', entity: `task:${t.id}` }); n++; }
    else if (!t.reminded_admin_at && now.getTime() - new Date(t.reminded_owner_at).getTime() >= REMIND_ADMIN_AFTER_HOURS * 3_600_000) {
      await dal.update('workflow_tasks', { reminded_admin_at: now.toISOString() }, { id: t.id }); await appendAudit(dal, { actor: 'system:tasks', action: 'task.reminder_admin', entity: `task:${t.id}` }); n++;
    }
  }
  return n;
}
