import type { Actor } from '../accounts/accounts.ts';
import { workingIn } from '../agents/history.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The job strip and the file cards (founder, 13 Nov 2026: "a dynamic interface tailored for any situation"). In the chat, a helper's job on a site shows as a small live
// strip: what it has done so far, how long, and a Stop button. When it finishes, each file it stored appears as a card with the next steps as buttons. Read from the run
// record only; nothing here asks a model anything.
export interface JobStep { action: string; name?: string; result: string }
export interface RunStrip {
  id: string; portal: string; goal: string; status: string; how: string; seconds: number;
  steps: JobStep[]; files: { id: string; name: string; type: string }[]; canStop: boolean;
}
const RECENT_MS = 30 * 60_000;

export async function jobsView(a: Actor, threadId: string, now = new Date()): Promise<RunStrip[]> {
  const runs = (await a.dal.find<{ id: string; kind: string; portal_id: string | null; goal: string; status: string; how: string; steps: JobStep[]; document_ids: string[]; thread_id: string | null; created_at: string; finished_at: string | null }>('portal_runs'))
    .filter((r) => r.thread_id === threadId && now.getTime() - +new Date(r.finished_at ?? r.created_at) < RECENT_MS)
    .sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
  const working = (await workingIn(a, threadId)).filter((w) => !runs.some((r) => (r as { task_id?: string | null }).task_id === w.id))
    .map((w): RunStrip => ({ id: w.id, portal: `agent:${w.agent}`, goal: w.goal, status: w.status === 'queued' ? 'queued' : 'thinking', how: 'model', seconds: Math.max(0, Math.round((now.getTime() - +new Date(w.since)) / 1000)), steps: [], files: [], canStop: false }));
  if (!runs.length) return working;
  const portals = new Map((await a.dal.find<{ id: string; name: string }>('portals')).map((p) => [p.id, p.name]));
  const docs = new Map((await a.dal.find<{ id: string; filename: string; type: string }>('source_documents')).map((d) => [d.id, d]));
  return [...working, ...runs.map((r) => ({
    id: r.id, portal: r.kind === 'computer' ? 'Computer' : portals.get(r.portal_id ?? '') ?? '?', goal: r.goal, status: r.status, how: r.how,
    seconds: Math.max(0, Math.round((new Date(r.finished_at ?? now).getTime() - +new Date(r.created_at)) / 1000)),
    steps: (Array.isArray(r.steps) ? r.steps : []).slice(-12).map((s) => { const x = s as unknown as { action: unknown; name?: string; target?: { name?: string }; result?: string }; return { action: typeof x.action === 'string' ? x.action : String((x.action as { action?: string } | null)?.action ?? ''), name: x.name ?? x.target?.name, result: x.result ?? '' }; }),
    files: (r.document_ids ?? []).flatMap((id) => { const d = docs.get(id); return d ? [{ id, name: d.filename, type: d.type }] : []; }),
    canStop: r.status === 'running' || r.status === 'waiting_for_person',
  }))];
}

/** One plain line for a step, in words a person would use. */
export function stepLabel(s: JobStep): string {
  const n = s.name ? `"${s.name}"` : '';
  const a = s.action;
  const done = a === 'login' ? 'Signed in' : a === 'need_login' ? 'Asked for the sign-in' : a === 'need_code' ? 'Asked for a code' : a === 'click' ? `Opened ${n || 'something'}` : a === 'type' ? 'Typed in a box' : a === 'select' ? 'Chose an option'
    : a === 'goto' ? 'Went to a page' : a === 'scroll' ? 'Scrolled down' : a === 'shell' ? 'Ran a command' : a === 'write' ? 'Wrote a file' : a === 'read' ? 'Read a file' : a === 'ls' ? 'Looked at the files' : a === 'keep' ? 'Kept a file for you' : a === 'find' ? 'Looked for a word on the page' : a === 'read_file' ? 'Read a file' : a === 'wait' ? 'Waited' : a === 'press' ? 'Pressed a key' : a === 'hover' ? `Looked under ${n || 'a menu'}` : a === 'back' ? 'Went back' : a === 'reload' ? 'Reloaded the page' : 'Did a step';
  return /^(Error|NOT done|That would change|That tried)/.test(s.result) ? `${done} (did not work)` : done;
}
const TYPE: Record<string, string> = { pdf: 'PDF', image: 'Picture', text: 'Text', xlsx: 'Sheet', eml: 'Mail', opaque: 'File' };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function jobCards(c: Ctx, threadId: string, jobs: RunStrip[]): string {
  const L = (k: string, v: Record<string, string | number> = {}) => esc(t(c.lang, k, v));
  const active = jobs.some((j) => j.canStop || j.status === 'thinking' || j.status === 'queued');
  const stopAll = active ? `<form method="post" action="/chat/t/${esc(threadId)}/stop-all" class="inline stopall"><button class="danger">${L('jobs.stopAll')}</button></form>` : '';
  return stopAll + jobs.map((j) => {
    const state = j.canStop ? L(j.status === 'waiting_for_person' ? 'jobs.waiting' : 'jobs.running') : L(`jobs.${j.status}`);
    const steps = j.steps.length ? `<ol class="jobsteps">${j.steps.map((s, i) => `<li class="${j.canStop && i === j.steps.length - 1 ? 'now' : 'ok'}">${esc(stepLabel(s))}</li>`).join('')}</ol>` : '';
    const stop = j.canStop ? `<form method="post" action="/chat/t/${esc(threadId)}/run/${esc(j.id)}/stop" class="inline"><button class="quiet">${L('jobs.stop')}</button></form>` : '';
    const files = j.files.map((f) => `<div class="filecard"><span class="ftype">${esc(TYPE[f.type] ?? 'File')}</span> <strong>${esc(f.name)}</strong>`
      + ` <a class="btn" href="/chat/t/${esc(threadId)}/file/${esc(f.id)}">${L('jobs.open')}</a>`
      + ` <a class="btn" href="/chat/t/${esc(threadId)}?say=${encodeURIComponent(t(c.lang, 'jobs.askAbout', { name: f.name }))}">${L('jobs.askAboutBtn')}</a></div>`).join('');
    return `<article class="jobstrip" aria-live="polite"><header><strong>${esc(j.portal.startsWith('agent:') ? t(c.lang, `helper.name.${j.portal.slice(6)}`) : j.portal)}</strong> <span class="muted">${state} · ${clock(j.seconds)}</span>${stop}</header><p class="muted">${esc(j.goal.slice(0, 120))}</p>${steps}${files}</article>`;
  }).join('');
}
