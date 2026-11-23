import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Asking a person with a small form (founder, 13 Nov 2026: "a dynamic interface tailored for any situation"). A helper that needs something it cannot get from the records
// (a sign-in, a one-time code, a date, a choice) states WHAT it needs as a spec; the page draws it as a compact form card in the chat (only there, never the Inbox), and the answer goes
// straight to the waiting job IN MEMORY. What a person types is never written to the database, the audit log or a chat message, and a secret field is never prefilled.
// If nobody answers in time the request expires and the job says so. A restart ends the wait (the answer lives in memory on purpose); the job is retried by the stale-job recovery in agents/team.ts and asks again, and `expireOrphanedForms` closes the old row.
export type FieldType = 'text' | 'password' | 'code' | 'choice' | 'date' | 'number' | 'yesno' | 'range' | 'file'; // file: the person drops a file; the answer is the stored document's id
/** The stretches of days a person can tap (the same words the recipes understand), or pick two dates. */
export const RANGE_WORDS = ['today', 'yesterday', 'this week', 'last week', 'this month', 'last month', 'last 7 days', 'last 30 days'];
export interface FormField { key: string; label: string; type: FieldType; required?: boolean; options?: string[]; hint?: string; value?: string }
export interface FormSpec {
  title: string; intro?: string; fields: FormField[];
  remember?: string | null;                                   // the words beside the "remember" box, or null for no box
  takeover?: { runId: string };                               // a person is asked to drive the helper's browser for a moment (the live view opens from the card)
  preview?: { lines: string[]; doLabel?: string };           // a "what I am about to do" card: no boxes, buttons "Do it" and "Not now"
  table?: { head: string[]; rows: string[][] };               // a small table to compare things, shown above the boxes
}
export interface FormAnswer { values: Record<string, string>; remember: boolean; id?: string } // id: the question, so a helper can cite the person's answer as its source
export interface FormRequest { id: string; run_id: string | null; thread_id: string | null; title: string; spec: FormSpec; status: 'open' | 'answered' | 'declined' | 'expired'; created_at: string }

export const WAIT_MS = 10 * 60_000;
const waiting = new Map<string, (a: FormAnswer | null) => void>();
const key = (tenantId: string, id: string) => `${tenantId}:${id}`;
const SECRET: FieldType[] = ['password', 'code'];

/** Called by a job: puts the form in front of people and waits. Resolves with the answer, or null if declined or timed out. */
export async function askForm(dal: TenantDal, o: { spec: FormSpec; runId?: string | null; threadId?: string | null; waitMs?: number }): Promise<FormAnswer | null> {
  const spec: FormSpec = { ...o.spec, fields: o.spec.fields.slice(0, 12).map((f) => ({ ...f, ...(SECRET.includes(f.type) ? { value: undefined } : {}) })) };
  if (!spec.fields.length && !spec.preview && !spec.takeover) throw new Error('A form needs at least one field, a preview or a take-over.');
  if (!o.threadId) return null; // forms are shown in a chat only: a job with no chat to ask in cannot ask, and says so (the caller reports it)
  const id = randomUUID();
  await dal.insert('form_requests', { id, run_id: o.runId ?? null, thread_id: o.threadId ?? null, title: spec.title.slice(0, 120), spec });
  await appendAudit(dal, { actor: 'system:forms', action: 'form.requested', entity: `form:${id}`, after: { title: spec.title.slice(0, 120), fields: spec.fields.map((f) => f.key), run: o.runId ?? null } });
  return new Promise<FormAnswer | null>((ok) => {
    const timer = setTimeout(() => { waiting.delete(key(dal.tenantId, id)); void dal.update('form_requests', { status: 'expired' }, { id }).catch(() => undefined); ok(null); }, o.waitMs ?? WAIT_MS);
    waiting.set(key(dal.tenantId, id), (a) => { clearTimeout(timer); waiting.delete(key(dal.tenantId, id)); ok(a); });
  });
}

/** The helper asked a person to drive the browser for this screen and the question is still open (so the person's own hands-off, afterwards, can end it). */
export async function takeoverAsked(dal: TenantDal, runId: string): Promise<string | null> {
  const r = (await dal.find<FormRequest>('form_requests', { status: 'open' })).find((x) => waiting.has(key(dal.tenantId, x.id)) && x.spec.takeover?.runId === runId);
  return r?.id ?? null;
}
/** The person did what was asked on the screen and stopped touching it: the card is closed for them, the same as pressing "Hand back" (audited as automatic). */
export async function settleTakeover(dal: TenantDal, id: string): Promise<void> {
  const resolve = waiting.get(key(dal.tenantId, id));
  if (!resolve || !(await dal.update('form_requests', { status: 'answered', answered_at: new Date().toISOString() }, { id, status: 'open' }))) return;
  await appendAudit(dal, { actor: 'system:forms', action: 'form.auto_handed_back', entity: `form:${id}` });
  resolve({ values: {}, remember: false, id });
}

/** A form still "open" long after its wait ran out (10 minutes, plus a minute's margin) can only be one whose waiting job is gone: the server restarted or the job died. It is closed so no ghost stays open (a job that is retried asks again; nothing a person typed was ever stored). Safe in any process: a live wait would already have timed out. */
export async function expireOrphanedForms(dal: TenantDal, now = new Date()): Promise<number> {
  let n = 0;
  for (const r of await dal.find<FormRequest>('form_requests', { status: 'open' })) {
    if (waiting.has(key(dal.tenantId, r.id)) || now.getTime() - +new Date(r.created_at) < WAIT_MS + 60_000) continue;
    if (await dal.update('form_requests', { status: 'expired' }, { id: r.id, status: 'open' })) { n++; await appendAudit(dal, { actor: 'system:forms', action: 'form.expired_orphan', entity: `form:${r.id}`, after: { title: r.title } }); }
  }
  return n;
}

/** The forms still waiting for an answer in one chat. */
export async function openForms(a: Actor, threadId: string): Promise<FormRequest[]> {
  return (await a.dal.find<FormRequest>('form_requests', { status: 'open' })).filter((r) => waiting.has(key(a.dal.tenantId, r.id)) && r.thread_id === threadId)
    .sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
}

/** Checks what was typed against what was asked, field by field, with the words a person can act on. */
export function checkAnswers(spec: FormSpec, raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of spec.fields) {
    let v = (raw[f.key] ?? '').trim();
    if (f.type === 'range') {
      // a tapped stretch of days, or two dates picked (from and to)
      const from = (raw[`${f.key}__from`] ?? '').trim(), to = (raw[`${f.key}__to`] ?? '').trim();
      if (!v && from && to) {
        if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)))) throw new AccountError(`${f.label}: choose both dates.`);
        if (from > to) throw new AccountError(`${f.label}: the first date must not be after the second.`);
        v = `${from}..${to}`;
      } else if (v && !RANGE_WORDS.includes(v)) throw new AccountError(`${f.label}: choose one of the options.`);
    }
    if (!v) { if (f.required !== false && f.type !== 'yesno') throw new AccountError(`${f.label}: please fill this in.`); continue; }
    if (v.length > 200) throw new AccountError(`${f.label}: that is too long.`);
    if (f.type === 'file' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) throw new AccountError(`${f.label}: choose a file.`);
    if (f.type === 'code' && !/^[A-Za-z0-9 -]{3,16}$/.test(v)) throw new AccountError(`${f.label}: a code is 3 to 16 letters or digits.`);
    if (f.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))) throw new AccountError(`${f.label}: choose a date.`);
    if (f.type === 'number' && !Number.isFinite(Number(v))) throw new AccountError(`${f.label}: enter a number.`);
    if (f.type === 'choice' && f.options && !f.options.includes(v)) throw new AccountError(`${f.label}: choose one of the options.`);
    if (f.type === 'yesno' && v !== 'yes' && v !== 'no') throw new AccountError(`${f.label}: choose yes or no.`);
    out[f.key] = v;
  }
  return out;
}

/** A person answers. Any member may (they are the one holding the phone or the password). Values are not stored. */
export async function answerForm(a: Actor, id: string, raw: Record<string, string>, remember: boolean): Promise<void> {
  const [r] = await a.dal.find<FormRequest>('form_requests', { id });
  const resolve = waiting.get(key(a.dal.tenantId, id));
  if (r?.status === 'open' && !resolve) throw new AccountError('The server restarted while this question was open, so the helper that asked it has to ask again. Nothing you typed was kept.');
  if (!r || r.status !== 'open' || !resolve) throw new AccountError('That question is no longer waiting for an answer.');
  const values = checkAnswers(r.spec, raw);
  await a.dal.update('form_requests', { status: 'answered', answered_by: a.profileId, answered_at: new Date().toISOString() }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'form.answered', entity: `form:${id}`, after: { fields: Object.keys(values), remember: remember && !!r.spec.remember } }); // who and which fields, never what
  resolve({ values, remember: remember && !!r.spec.remember, id });
}

export async function declineForm(a: Actor, id: string): Promise<void> {
  const [r] = await a.dal.find<FormRequest>('form_requests', { id });
  const resolve = waiting.get(key(a.dal.tenantId, id));
  if (!r || r.status !== 'open' || !resolve) throw new AccountError('That question is no longer waiting for an answer.');
  await a.dal.update('form_requests', { status: 'declined', answered_by: a.profileId, answered_at: new Date().toISOString() }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'form.declined', entity: `form:${id}` });
  resolve(null);
}

/** A job that was not started from a chat still has to ask in one: the chat it came from, or a new one named for the job (the Inbox then points to it). */
export async function chatForJob(a: Actor, threadId: string | null | undefined, title: string): Promise<string> {
  if (threadId) return threadId;
  const { newThread } = await import('./chat.ts');
  return newThread(a, { title, agent: null });
}

/** Chats with a question waiting, for the Inbox to point to (the question itself is only ever shown in the chat). */
export async function chatsWaiting(a: Actor): Promise<{ id: string; title: string; question: string }[]> {
  const open = (await a.dal.find<FormRequest>('form_requests', { status: 'open' })).filter((r) => waiting.has(key(a.dal.tenantId, r.id)) && r.thread_id);
  const threads = await a.dal.find<{ id: string; title: string }>('chat_threads');
  const seen = new Set<string>();
  return open.flatMap((r) => { if (seen.has(r.thread_id!)) return []; seen.add(r.thread_id!); return [{ id: r.thread_id!, title: threads.find((t) => t.id === r.thread_id)?.title ?? 'Chat', question: r.spec.title }]; });
}
