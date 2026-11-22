import type { Actor } from '../accounts/accounts.ts';
import { AGENTS, type Agent } from './capabilities.ts';
import { DROPPED } from './overview.ts';
import { privacyOn } from '../memory/privacy.ts';

// What the helpers did (founder, 15 Nov 2026, from a study of another product's screens): three plain views on the Helpers tab, read only from records the platform wrote.
//  Activity: what each helper did, newest first, with how many sources it read. Made: the files its jobs brought back. Runs: each job on a site or on the computer, with its time and what it used.
// Suggested jobs: things the helpers' own standing checks already noticed, offered as one tap to queue. A suggestion is a job on a list, not an action: anything that goes outside still waits for "Do it".
const DAY = 86_400_000;
interface TaskRow { id: string; agent: string; goal: string; status: string; parent_id: string | null; thread_id: string | null; created_at: Date | string; started_at: Date | string | null; finished_at: Date | string | null; result: { summary: string; evidence: unknown[] } | null }
interface RunRow { id: string; kind: string; portal_id: string | null; goal: string; status: string; how: string; thread_id: string | null; document_ids: string[] | null; model_calls: number | null; sandbox_seconds: number | null; created_at: Date | string; finished_at: Date | string | null }
const iso = (d: Date | string | null | undefined) => new Date(d ?? 0).toISOString();

export interface ActivityLine { id: string; agent: string; goal: string; status: string; summary: string | null; sources: number; at: string; thread: string | null }
export async function activityView(a: Actor, limit = 30): Promise<ActivityLine[]> {
  return (await a.dal.find<TaskRow>('agent_tasks')).filter((r) => !r.parent_id && r.status !== 'queued' && r.result?.summary !== DROPPED)
    .map((r) => ({ id: r.id, agent: r.agent, goal: r.goal.slice(0, 160), status: r.status, summary: r.result?.summary ? r.result.summary.replace(/\s+/g, ' ').slice(0, 200) : null, sources: r.result?.evidence?.length ?? 0, at: iso(r.finished_at ?? r.started_at ?? r.created_at), thread: r.thread_id }))
    .sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, limit);
}

export interface RunLine { id: string; goal: string; where: 'site' | 'computer'; status: string; how: string; minutes: number; calls: number; files: number; at: string; thread: string | null }
export async function runsView(a: Actor, limit = 30): Promise<RunLine[]> {
  return (await a.dal.find<RunRow>('portal_runs')).map((r) => ({ id: r.id, goal: r.goal.slice(0, 160), where: (r.kind === 'computer' ? 'computer' : 'site') as RunLine['where'], status: r.status, how: r.how, minutes: Math.round(((r.sandbox_seconds ?? 0) / 60) * 10) / 10, calls: r.model_calls ?? 0, files: (r.document_ids ?? []).length, at: iso(r.finished_at ?? r.created_at), thread: r.thread_id }))
    .sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, limit);
}

export interface MadeLine { id: string; name: string; type: string; goal: string; at: string; thread: string | null }
/** Files that jobs brought back. Uploaded documents are for admins only (the same rule as the filing system), so an employee gets a count and no names. */
export async function madeView(a: Actor, limit = 30): Promise<{ files: MadeLine[]; hidden: number }> {
  const runs = (await a.dal.find<RunRow>('portal_runs')).filter((r) => (r.document_ids ?? []).length);
  const ids = runs.flatMap((r) => r.document_ids ?? []);
  if (a.role !== 'admin' && privacyOn()) return { files: [], hidden: ids.length };
  const docs = new Map((await a.dal.find<{ id: string; filename: string | null; type: string }>('source_documents')).map((d) => [d.id, d]));
  const files = runs.flatMap((r) => (r.document_ids ?? []).flatMap((id) => { const d = docs.get(id); return d ? [{ id, name: d.filename ?? `${d.type} file`, type: d.type, goal: r.goal.slice(0, 120), at: iso(r.finished_at ?? r.created_at), thread: r.thread_id }] : []; }))
    .sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, limit);
  return { files, hidden: 0 };
}

/** Helpers working on a job that came from this chat (waiting for a free worker, or thinking), newest first: what the chat shows while nothing else is visible yet. */
export async function workingIn(a: Actor, threadId: string, withRuns = false /* also the jobs that already have a run (their machine may still be starting): for the screen panel */): Promise<{ id: string; agent: string; goal: string; status: 'queued' | 'running'; since: string }[]> {
  const runs = (await a.dal.find<{ task_id: string | null; status: string }>('portal_runs')).filter((r) => r.task_id && (r.status === 'running' || r.status === 'waiting_for_person')).map((r) => r.task_id!);
  return (await a.dal.find<TaskRow>('agent_tasks')).filter((r) => r.thread_id === threadId && !r.parent_id && (r.status === 'queued' || r.status === 'running'))
    .filter((r) => withRuns || !runs.includes(r.id)) // in the chat strip a job that has a run is shown by that run
    .map((r) => ({ id: r.id, agent: r.agent, goal: r.goal.slice(0, 120), status: r.status as 'queued' | 'running', since: iso(r.started_at ?? r.created_at) }))
    .sort((x, y) => +new Date(y.since) - +new Date(x.since));
}

export interface Suggestion { id: string; agent: Agent; text: string; goal: string; urgent: boolean }
const toAgent = (k: string): Agent | null => (AGENTS as readonly string[]).includes(k) ? k as Agent : k === 'strategy' ? 'admin' : null; // rows from before Strategy joined Admin
/** Up to three things a helper's standing check noticed, which no job on a list is already about. Read from the alerts; nothing is made up. */
export async function suggestions(a: Actor, now = new Date()): Promise<Suggestion[]> {
  const alerts = (await a.dal.find<{ id: string; agent: string; summary: string; urgent: boolean; status: string; snooze_until: Date | string | null; raised_at: Date | string }>('loop_alerts'))
    .filter((x) => x.status === 'open' && (!x.snooze_until || new Date(x.snooze_until) <= now));
  const recent = new Set((await a.dal.find<TaskRow>('agent_tasks')).filter((r) => now.getTime() - +new Date(r.created_at) < 7 * DAY).map((r) => r.goal));
  const out: Suggestion[] = [];
  for (const x of alerts.sort((p, q) => Number(q.urgent) - Number(p.urgent) || +new Date(q.raised_at) - +new Date(p.raised_at))) {
    const agent = toAgent(x.agent); if (!agent) continue;
    const goal = `Look into this and report back: ${x.summary}`.slice(0, 1000);
    if (recent.has(goal)) continue;
    out.push({ id: x.id, agent, text: x.summary.slice(0, 140), goal, urgent: x.urgent });
    if (out.length >= 3) break;
  }
  return out;
}
