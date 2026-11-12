import { checkLine, writeChecked } from '../agents/checks.ts';
import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { draftClientMessage } from '../agents/sales.ts';
import { NOT_DONE, type Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { LOST, canSeeClient, getClient, setClientStage, stageList } from './clients.ts';

// One job record from intake to close (Session 13H, revised 8 Nov 2026). A client has a series of jobs; the client's stage is the stage of the
// current open one. A job points at things (links, each with its source) and never copies them. Time in each stage is read from the audit
// log. A stage moves by recorded evidence, or by a person (audited); a job is never closed with an open task or an unapproved quote.
// Nothing here records who did what beyond the audit the platform already keeps: no per-person field.
// Placeholders, open decisions in master.md: the reference format (J-0001), what counts as closed (the last stage in the list) and how
// long before a job is called stuck (not built).
const fail = (m: string): never => { throw new AccountError(m); };

export type LinkKind = 'enquiry' | 'document' | 'quote' | 'approval' | 'order_check' | 'run' | 'task';
const TABLE: Record<LinkKind, string> = { enquiry: 'source_documents', document: 'source_documents', quote: 'quotes', approval: 'approvals', order_check: 'order_confirmations', run: 'runs', task: 'workflow_tasks' };
export interface Job { id: string; counterparty_id: string; reference: string; title: string; stage: string; status: 'open' | 'closed' | 'cancelled'; opened_at: string; closed_at: string | null }
export interface JobLink { id: string; job_id: string; kind: LinkKind; ref: string; source: string }

const jobsOf = async (a: Actor, clientId: string) => (await a.dal.find<Job>('jobs', { counterparty_id: clientId })).sort((x, y) => +new Date(x.opened_at) - +new Date(y.opened_at) || x.reference.localeCompare(y.reference));
export const openJobs = async (a: Actor, clientId: string) => (await jobsOf(a, clientId)).filter((j) => j.status === 'open');
export const currentJob = async (a: Actor, clientId: string) => (await openJobs(a, clientId)).at(-1);

// A job the person may see; anything else reads as missing, the same words either way.
export async function getJob(a: Actor, jobId: string): Promise<Job> {
  const j = (await a.dal.find<Job>('jobs', { id: jobId }))[0];
  if (!j || !(await canSeeClient(a, j.counterparty_id))) return fail('That job does not exist.');
  return j;
}
export async function clientJobs(a: Actor, clientId: string): Promise<Job[]> { await getClient(a, clientId); return jobsOf(a, clientId); }

export async function openJob(a: Actor, clientId: string, title = ''): Promise<Job> {
  const [c] = await a.dal.find<{ stage: string | null }>('counterparties', { id: clientId, type: 'client' });
  if (!c) return fail('That client does not exist.');
  if (await currentJob(a, clientId)) fail('This client already has an open job. Close it first.');
  const stage = c.stage ?? (await stageList(a))[0];
  const n = (await a.dal.find('jobs')).length + 1;
  const id = randomUUID(), reference = `J-${String(n).padStart(4, '0')}`;
  await a.dal.insert('jobs', { id, counterparty_id: clientId, reference, title: title.trim().replace(/\s+/g, ' ').slice(0, 120), stage });
  await appendAudit(a.dal, { actor: a.profileId, action: 'job.opened', entity: `job:${id}`, after: { reference, client: clientId, stage } });
  return (await a.dal.find<Job>('jobs', { id }))[0];
}

// Links something to a job. The thing must exist in this organisation (another organisation's id reads as missing), and the link keeps the
// source that justifies it. A second link of the same thing is a no-op.
export async function linkJob(a: Actor, jobId: string, kind: LinkKind, ref: string, source: string): Promise<void> {
  if (!source.trim()) fail('A link needs its source.');
  if (!(await a.dal.find('jobs', { id: jobId })).length) fail('That job does not exist.');
  if (!(await a.dal.find(TABLE[kind], { id: ref })).length) fail('That item does not exist.');
  if ((await a.dal.find<JobLink>('job_links', { job_id: jobId })).some((l) => l.kind === kind && l.ref === ref)) return;
  await a.dal.insert('job_links', { id: randomUUID(), job_id: jobId, kind, ref, source });
  await appendAudit(a.dal, { actor: a.profileId, action: 'job.linked', entity: `job:${jobId}`, after: { kind, ref }, source });
}
export const jobLinks = async (a: Actor, jobId: string) => (await getJob(a, jobId), (await a.dal.find<JobLink & { created_at: string }>('job_links', { job_id: jobId })).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at)));

// Links to the client's current job, opening one if none is open (a quote about a client who has no open job starts one).
export async function attach(a: Actor, clientId: string, kind: LinkKind, ref: string, source: string): Promise<Job> {
  const job = (await currentJob(a, clientId)) ?? await openJob(a, clientId);
  await linkJob(a, job.id, kind, ref, source);
  return job;
}

// --- Stage moves ------------------------------------------------------------------------------------------------------------------
export interface Evidence { kind: 'quote' | 'order_check' | 'approval' | 'task'; ref: string }

// The thing that justifies a move must be recorded, in this organisation, and in the right state. Otherwise the move is refused.
async function checkEvidence(a: Actor, clientId: string, e: Evidence): Promise<void> {
  const [row] = await a.dal.find<{ status: string; client_id?: string; evidence_ref?: string | null }>(TABLE[e.kind], { id: e.ref });
  const ok = !!row && (e.kind === 'quote' ? row.status === 'approved' && row.client_id === clientId
    : e.kind === 'order_check' ? row.status === 'matched'
    : e.kind === 'approval' ? row.status === 'approved'
    : row.status === 'done' && !!row.evidence_ref); // a task counts only when it was closed with proof
  if (!ok) fail('The stage did not move: there is no recorded evidence for it.');
}

// A job closes only when nothing is left open on it: no open task, no quote that has not been decided.
export async function whatBlocksClosing(a: Actor, jobId: string): Promise<string[]> {
  const out: string[] = [];
  for (const l of await a.dal.find<JobLink>('job_links', { job_id: jobId })) {
    if (l.kind === 'task') { const [t] = await a.dal.find<{ status: string; label: string }>('workflow_tasks', { id: l.ref }); if (t?.status === 'open') out.push(`A task is still open: ${t.label}.`); }
    if (l.kind === 'quote') { const [q] = await a.dal.find<{ status: string }>('quotes', { id: l.ref }); if (q && (q.status === 'draft' || q.status === 'pending_approval')) out.push('A quote is waiting for approval.'); }
  }
  return out;
}

// Moves a client, and the job it is on, to a stage. With evidence the move rests on a recorded thing; without it a person moved it, and the
// audit says so. Closing (the last stage) is refused while something is open on the job. Lost cancels the job.
// Things that follow a move to a stage (the order-to-cash chain registers itself here, chat/chain.ts). A hook that fails never stops the move.
type StageHook = (a: Actor, clientId: string, stage: string) => Promise<void>;
const stageHooks: StageHook[] = [];
export const onStageMoved = (f: StageHook): void => void stageHooks.push(f);

export async function moveClient(a: Actor, clientId: string, stage: string, ev?: Evidence): Promise<void> {
  const c = await getClient(a, clientId);
  if (c.stage === stage) return;
  const job = await currentJob(a, clientId);
  if (ev) await checkEvidence(a, clientId, ev);
  const last = (await stageList(a)).at(-1);
  if (job && stage === last) { const open = await whatBlocksClosing(a, job.id); if (open.length) fail(`This job cannot be closed yet. ${open.join(' ')}`); }
  await setClientStage(a, clientId, stage, ev && `${ev.kind}:${ev.ref}`);
  for (const h of stageHooks) { try { await h(a, clientId, stage); } catch { /* the move stands */ } }
  if (!job) return;
  if (ev) await linkJob(a, job.id, ev.kind, ev.ref, `${ev.kind}:${ev.ref}`);
  const status = stage === last ? 'closed' : stage === LOST ? 'cancelled' : 'open';
  await a.dal.update('jobs', { stage, status, ...(status !== 'open' && { closed_at: new Date().toISOString() }) }, { id: job.id });
  // Offer a status update (founder, 9 Nov 2026): only an offer in the client's chat. No model runs until a person presses the button on the job page.
  const th = (await a.dal.find<{ id: string; client_id: string | null }>('chat_threads')).find((x) => x.client_id === clientId);
  if (th && status === 'open') await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, agent: 'sales', thread_id: th.id, content: `${job.reference} is now at ${stage}. If the client should hear about it, draft an update from the job page: /jobs/${job.id}. Nothing is sent until you approve it.` });
  await appendAudit(a.dal, { actor: a.profileId, action: status === 'closed' ? 'job.closed' : status === 'cancelled' ? 'job.cancelled' : 'job.stage_changed', entity: `job:${job.id}`, before: { stage: job.stage }, after: { stage, by: ev ? 'evidence' : 'person', ...(ev && { evidence: `${ev.kind}:${ev.ref}` }) } });
}

// --- Time, read from the audit log ----------------------------------------------------------------------------------------------
export interface Ev { action: string; before?: { stage?: string } | null; after?: { stage?: string } | null; at: string | Date }
// Milliseconds in each stage, and intake to close (null while open). Computed from the events, never stored twice.
export function stageTimes(events: Ev[], now?: Date): { perStage: Record<string, number>; total: number | null } {
  const perStage: Record<string, number> = {};
  let cur: { stage: string; at: number } | null = null, start = 0, total: number | null = null;
  const t = (e: Ev) => +new Date(e.at);
  const spend = (to: number) => { if (cur) perStage[cur.stage] = (perStage[cur.stage] ?? 0) + to - cur.at; };
  for (const e of events) {
    if (e.action === 'job.opened') { cur = { stage: e.after?.stage ?? '?', at: t(e) }; start = t(e); }
    else if (e.action === 'job.stage_changed') { spend(t(e)); cur = { stage: e.after?.stage ?? '?', at: t(e) }; }
    else if (e.action === 'job.closed' || e.action === 'job.cancelled') { spend(t(e)); cur = null; total = t(e) - start; }
  }
  if (cur && now) spend(+now);
  return { perStage, total };
}
export async function jobTimes(a: Actor, jobId: string, now = new Date()) {
  await getJob(a, jobId);
  return stageTimes((await a.dal.find<Ev & { entity: string }>('audit_log')).filter((e) => e.entity === `job:${jobId}`), now);
}

// --- Mail finds its job ---------------------------------------------------------------------------------------------------------
// One open job per client at a time (founder, 9 Nov 2026), so there is nothing to guess: mail from a client joins their open job, or starts
// one if none is open. A new request while a job is open is part of that job until it is closed.
export interface MailForJob { documentId: string; subject?: string | null; sender: string }

export async function placeMail(a: Actor, clientId: string, m: MailForJob): Promise<'attached' | 'opened'> {
  const job = await currentJob(a, clientId);
  const j = job ?? await openJob(a, clientId, m.subject ?? '');
  await linkJob(a, j.id, job ? 'document' : 'enquiry', m.documentId, `source_document:${m.documentId}`);
  return job ? 'attached' : 'opened';
}

// --- Status update, drafted from the record ---------------------------------------------------------------------------------------
// The Sales helper's writer drafts a plain update from the job's facts and nothing else. It is a draft with an approval card: nothing is sent
// from here. The model only writes text; the card says so.
export async function jobFacts(a: Actor, jobId: string): Promise<string[]> {
  const j = await getJob(a, jobId);
  const facts = [`Reference: ${j.reference}`, ...(j.title ? [`About: ${j.title}`] : []), `Stage: ${j.stage}`, `Opened: ${new Date(j.opened_at).toISOString().slice(0, 10)}`];
  for (const l of await a.dal.find<JobLink>('job_links', { job_id: jobId })) {
    if (l.kind === 'quote') { const [q] = await a.dal.find<{ status: string; items: { item: string; quantity: number; sell: number; currency: string }[] }>('quotes', { id: l.ref }); if (q) facts.push(`Quote (${q.status}): ${q.items.map((i) => `${i.quantity} x ${i.item} at ${i.sell} ${i.currency}`).join('; ')}`); }
    else if (l.kind === 'order_check') { const [o] = await a.dal.find<{ status: string; order_reference: string }>('order_confirmations', { id: l.ref }); if (o) facts.push(`Order check ${o.order_reference}: ${o.status}`); }
    else if (l.kind === 'task') { const [t] = await a.dal.find<{ status: string; label: string }>('workflow_tasks', { id: l.ref }); if (t) facts.push(`Task (${t.status}): ${t.label}`); }
  }
  return facts;
}

export async function draftStatusUpdate(a: Actor, writer: Writer, jobId: string): Promise<{ approvalId: string; text: string }> {
  const j = await getJob(a, jobId);
  const client = await getClient(a, j.counterparty_id);
  const facts = await jobFacts(a, jobId);
  const { text, issues } = await writeChecked(writer, 'Write a short, plain, polite status update to a client. Use only the facts given. Do not add dates, promises, prices or anything else that is not in the facts.', facts.join('\n'));
  const r = await draftClientMessage(a, { clientId: client.id, kind: 'update', quoteId: '', text, note: `Written by a model from this job's record only (${facts.length} facts). ${NOT_DONE}${issues.length ? ` ${checkLine(issues)}` : ''}` });
  await linkJob(a, jobId, 'approval', r.approvalId, `message:${r.messageId}`);
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'job.update_drafted', entity: `job:${jobId}`, source: `message:${r.messageId}`, model_version: writer.model, prompt_version: writer.promptVersion });
  return { approvalId: r.approvalId, text };
}
