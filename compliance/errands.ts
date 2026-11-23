import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { openedPage } from './requirements.ts';

// Errands (founder, 22 Nov 2026: "self research", "ask a professional for some"). Something only a person can do (register the business, open an account, file, sign) as a short list of steps.
// A step the person does themselves must rest on a public page a helper opened in that job (its address, and the day the platform read it); a step for a professional says who to ask and why, and needs no page.
// The platform never writes a rule, a fee or a date itself, never says anything is "compliant", and never files or pays: "done" is the person's word, kept with who said it.
export type StepStatus = 'todo' | 'done' | 'stuck' | 'not_needed';
export interface Step { text: string; kind: 'self' | 'professional'; who?: string; reason?: string; source_url?: string; source_ref?: string; read_on?: string; prepared?: string; status: StepStatus; by?: string; at?: string; note?: string }
export interface Errand { id: string; country: string; title: string; why: string; steps: Step[]; not_known: string | null; status: 'open' | 'done' | 'dropped'; created_by: string; created_at: Date | string }

export const MAX_STEPS = 12;
export const MAX_OPEN_ERRANDS = 15; // a helper cannot bury the person in lists: finish or drop some first
export const STALE_DAYS = 30; // a page read longer ago than this is shown as "check the page again"; the platform never says a step is still right
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const s = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

export interface StepInput { text?: unknown; professional?: unknown; who?: unknown; reason?: unknown; source_url?: unknown; source_ref?: unknown; prepared?: unknown }

export async function addErrand(a: Actor, o: { country: string; title: string; why: string; steps: StepInput[]; notKnown?: string; opened: Iterable<string>; by: string }): Promise<string> {
  const country = s(o.country, 60), title = s(o.title, 120), why = s(o.why, 500);
  if (!country || !title || !why) throw new AccountError('An errand needs a country, a title and why it is needed.');
  if (o.steps.length < 1 || o.steps.length > MAX_STEPS) throw new AccountError(`An errand has 1 to ${MAX_STEPS} steps.`);
  const opened = [...o.opened], day = new Date().toISOString().slice(0, 10);
  const steps: Step[] = o.steps.map((x, i) => {
    const text = s(x.text, 400), pro = x.professional === true, url = s(x.source_url, 500), ref = s(x.source_ref, 120).replace(/^\[|\]$/g, '');
    // An official guide the helper downloaded and the platform read is a source too: cite it as source_ref (source_document:...), never one the job did not read.
    if (ref && !opened.includes(ref)) throw new AccountError(`Step ${i + 1}: you cited ${ref} but did not read it in this job.`);
    if (!text) throw new AccountError(`Step ${i + 1} has no text.`);
    if (/\bcompl(?:iant|ies|y with)\b/i.test(text)) throw new AccountError(`Step ${i + 1}: say what to do, not whether the business meets a rule. Nothing here is called compliant.`);
    if (url && (!/^https?:\/\//.test(url) || !openedPage(opened, url))) throw new AccountError(`Step ${i + 1}: the source must be the address of a public page you opened in this job.`);
    if (pro) {
      const who = s(x.who, 80), reason = s(x.reason, 300);
      if (!who || !reason) throw new AccountError(`Step ${i + 1} is for a professional: say which kind (an accountant, a lawyer) and why.`);
      return { text, kind: 'professional', who, reason, ...(url && { source_url: url, read_on: day }), ...(ref && { source_ref: ref, read_on: day }), ...(s(x.prepared, 600) && { prepared: s(x.prepared, 600) }), status: 'todo' };
    }
    if (!url && !ref) throw new AccountError(`Step ${i + 1}: a step for the person needs the public page it comes from (open it first), or a guide you downloaded and read (source_ref). If you cannot find one, make it a step for a professional, or leave it out.`);
    return { text, kind: 'self', ...(url && { source_url: url }), ...(ref && { source_ref: ref }), read_on: day, ...(s(x.prepared, 600) && { prepared: s(x.prepared, 600) }), status: 'todo' };
  });
  const open = (await a.dal.find<Errand>('errands', {})).filter((e) => e.status === 'open');
  if (open.some((e) => norm(e.country) === norm(country) && norm(e.title) === norm(title))) throw new AccountError('That errand is already open.');
  if (open.length >= MAX_OPEN_ERRANDS) throw new AccountError(`There are already ${MAX_OPEN_ERRANDS} open errands. Ask the person to finish or drop some before adding more.`);
  const id = randomUUID();
  await a.dal.insert('errands', { id, country, title, why, steps, not_known: s(o.notKnown, 500) || null, created_by: o.by });
  await appendAudit(a.dal, { actor: o.by, action: 'errand.added', entity: `errand:${id}`, after: { country, title, steps: steps.length } });
  return id;
}

/** Days since a step's page was read (null when there is no date). */
export const ageDays = (x: { read_on?: string }, now = new Date()) => (x.read_on ? Math.floor((+now - +new Date(x.read_on)) / 86_400_000) : null);
/** The site's own start page, not a specific page: shown as such so nobody mistakes it for the exact page. */
export const broadSource = (url?: string) => { try { return !!url && new URL(url).pathname.replace(/\/+$/, '') === ''; } catch { return false; } };

export const listErrands = async (a: Actor, all = false) => (await a.dal.find<Errand>('errands', {})).filter((e) => all || e.status === 'open').sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));

/** A person's word on one step. Returns the errand's new state. Never done by the platform on its own. */
export async function setStep(a: Actor, id: string, index: number, to: StepStatus, by: string, source: string, note?: string): Promise<Errand['status']> {
  const [e] = await a.dal.find<Errand>('errands', { id });
  if (!e) throw new AccountError('No errand has that id.');
  if (e.status !== 'open') throw new AccountError(`That errand is already ${e.status}.`);
  const steps = e.steps.map((x) => ({ ...x }));
  if (!Number.isInteger(index) || index < 0 || index >= steps.length) throw new AccountError('No step has that number.');
  if (!['todo', 'done', 'stuck', 'not_needed'].includes(to)) throw new AccountError('A step is todo, done, stuck or not needed.');
  steps[index] = { ...steps[index], status: to, by, at: new Date().toISOString(), ...(note?.trim() && { note: note.trim().slice(0, 300) }) };
  const status: Errand['status'] = steps.every((x) => x.status === 'done' || x.status === 'not_needed') ? 'done' : 'open';
  if (!(await a.dal.update('errands', { steps, status }, { id, status: 'open' }))) throw new AccountError('That errand changed meanwhile; look again.');
  await appendAudit(a.dal, { actor: by, action: 'errand.step', entity: `errand:${id}`, after: { step: index + 1, status: to, errand: status }, source });
  return status;
}

export async function dropErrand(a: Actor, id: string, by: string): Promise<void> {
  if (!(await a.dal.update('errands', { status: 'dropped' }, { id, status: 'open' }))) throw new AccountError('No open errand has that id.');
  await appendAudit(a.dal, { actor: by, action: 'errand.dropped', entity: `errand:${id}` });
}
