import { marketingScore } from '../marketing/scoreboard.ts';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { MAX_WORKERS } from '../config/asks.ts';
import { usageToday } from '../config/usage.ts';
import { AGENT_NAME, AGENTS, CAPABILITIES, type Agent } from './capabilities.ts';
import { allPaused, pausedAgents } from './core.ts';
import { loopStates } from './loops.ts';
import { NO_STANDING_WORK } from './standing.ts';
import { startTask, workersOf } from './team.ts';
import { screensFor, type ScreenInfo } from '../portals/screens.ts';

// The Helpers tab (founder, 14 Nov 2026): one calm page that says what each helper is doing, what waits in its list and in what order, who (which numbered worker) is on what, what it
// does on its own, and what needs a person. Everything here is read from records the platform wrote; nothing is estimated. The page exists so that the Inbox and the chats do not
// have to carry this: they show a helper only when it needs a person.
export const PRIORITIES = { first: 1, normal: 2, later: 3 } as const;
export type PriorityName = keyof typeof PRIORITIES;
const DAY = 86_400_000;
export const DROPPED = 'Taken off the list by a person before it started.'; // a job a person removed is not a job that failed
const short = (g: Agent) => AGENT_NAME[g].replace(/ agent$/, '');

// When the background pass last visited each business (kept in memory: it says "not yet" after a restart until the next pass, which is within a minute).
const beats = new Map<string, number>();
export const beat = (tenantId: string, at = Date.now()) => void beats.set(tenantId, at);

interface Row { id: string; agent: string; goal: string; status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'; priority: number; worker: number | null; parent_id: string | null; created_by: string; thread_id: string | null; created_at: Date | string; started_at: Date | string | null; finished_at: Date | string | null; result: { summary: string; evidence: unknown[] } | null; transcript?: { role: string; content?: string }[]; plan?: { text: string; outcome: string | null }[] }
export interface JobLine { id: string; goal: string; status: Row['status']; priority: number; worker: number | null; at: string; summary: string | null; sources: number; mine: boolean; thread: string | null }
export interface WorkerView { n: number; job: JobLine | null; extra: boolean }
export interface HelperView {
  agent: Agent; name: string; does: string; state: 'paused' | 'working' | 'needs' | 'ready'; paused: boolean;
  thought: string | null; workerCount: number; workers: WorkerView[]; waiting: JobLine[]; recent: JobLine[]; needsYou: JobLine[];
  standing: { id: string; title: string; goal: string; reads: string[]; usesModel: boolean; dismissed: number; on: boolean; stopped: boolean; last: string | null }[]; noStanding: string | null;
  score: import('../marketing/scoreboard.ts').Score | null; // marketing only
}
export interface FeedLine { id: string; agent: string; text: string; status: Row['status']; at: string }
/** The first sentence of a text, plain, at most 110 characters: what a card or the task list can show on one line. */
export function oneSentence(text: string | null | undefined, max = 110): string {
  const t = (text ?? '').replace(/[*#`_>]/g, '').replace(/\s+/g, ' ').trim(), first = t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}
// What a helper is thinking: the last thing it said while working, or the step it is on; nothing when it is idle. Read from the job's saved record, so it is what the helper really wrote.
const thoughtOf = (r: Row | undefined): string | null => {
  if (!r) return null;
  const said = [...(r.transcript ?? [])].reverse().find((m) => m.role === 'assistant' && (m.content ?? '').trim());
  return oneSentence(said?.content) || oneSentence((r.plan ?? []).find((p) => p.outcome === null)?.text) || null;
};
export interface HelpersView {
  feed: FeedLine[]; 
  admin: boolean; paused: boolean; working: number; waiting: number; needs: number; lastPass: string | null;
  usage: { calls: number; limit: number; stopped: boolean; minutes: number; minutesLimit: number } | null; helpers: HelperView[]; maxWorkers: number; screens: ScreenInfo[];
}

const RANK = { running: 0, queued: 1, failed: 2, stopped: 2, done: 3 } as const;
const line = (a: Actor, r: Row): JobLine => ({ id: r.id, goal: r.goal.slice(0, 160), status: r.status, priority: r.priority, worker: r.worker, at: new Date(r.finished_at ?? r.started_at ?? r.created_at).toISOString(), summary: r.result?.summary ? r.result.summary.replace(/\s+/g, ' ').slice(0, 200) : null, sources: r.result?.evidence?.length ?? 0, mine: r.created_by === a.profileId, thread: r.thread_id });

export async function helpersView(a: Actor, now = new Date()): Promise<HelpersView> {
  const rows = (await a.dal.find<Row>('agent_tasks')).filter((r) => !r.parent_id || r.status === 'running'); // a handed-over job is part of its parent's, unless it is on a worker right now
  const every = await a.dal.find<Row>('agent_tasks');
  const paused = await pausedAgents(a), loops = await loopStates(a), admin = a.role === 'admin';
  const helpers: HelperView[] = [];
  for (const g of AGENTS) {
    const mine = rows.filter((r) => r.agent === g);
    const n = await workersOf(a.dal, g);
    const running = mine.filter((r) => r.status === 'running');
    const workers: WorkerView[] = Array.from({ length: n }, (_, i) => ({ n: i + 1, job: null, extra: false }));
    for (const r of running) {
      const w = r.worker !== null && r.worker <= n ? workers[r.worker - 1] : undefined;
      if (w && !w.job) w.job = line(a, r); else workers.push({ n: r.worker ?? 0, job: line(a, r), extra: true }); // more running than workers now set, or an unnumbered handed-over job: shown, not hidden
    }
    const waiting = mine.filter((r) => r.status === 'queued').sort((x, y) => x.priority - y.priority || +new Date(x.created_at) - +new Date(y.created_at)).map((r) => line(a, r));
    const ended = mine.filter((r) => r.status === 'done' || r.status === 'failed' || r.status === 'stopped').sort((x, y) => +new Date(y.finished_at ?? y.created_at) - +new Date(x.finished_at ?? x.created_at));
    const needsYou = ended.filter((r) => (r.status === 'failed' || r.status === 'stopped') && r.result?.summary !== DROPPED && now.getTime() - +new Date(r.finished_at ?? r.created_at) < 3 * DAY).slice(0, 3).map((r) => line(a, r));
    const isPaused = paused.includes(g);
    helpers.push({
      agent: g, name: short(g), does: CAPABILITIES[g].does.split('. ')[0].replace(/\.$/, ''), paused: isPaused,
      state: isPaused ? 'paused' : running.length ? 'working' : needsYou.length ? 'needs' : 'ready',
      thought: thoughtOf(running.sort((x, y) => +new Date(y.started_at ?? 0) - +new Date(x.started_at ?? 0))[0] ?? every.filter((r) => r.agent === g && r.status === 'running').at(0)), workerCount: n, workers, waiting, recent: ended.filter((r) => r.status === 'done').slice(0, 3).map((r) => line(a, r)), needsYou,
      standing: loops.filter((l) => l.agent === g).map((l) => ({ id: l.id, title: l.title, goal: l.goal, reads: l.reads, usesModel: l.usesModel, dismissed: l.dismissed, on: l.on, stopped: l.stopped, last: l.last ? new Date(l.last.at).toISOString() : null })),
      noStanding: NO_STANDING_WORK[g] ?? null,
      score: g === 'marketing' ? await marketingScore(a) : null,
    });
  }
  const u = admin ? await usageToday(a.dal, now) : null;
  const beatAt = beats.get(a.dal.tenantId);
  // The rolling list: what every helper is on or waiting for, then what ended in the last six hours. One sentence each, from the goal the Admin gave.
  const feed: FeedLine[] = every.filter((r) => r.status === 'running' || r.status === 'queued' || (r.result?.summary !== DROPPED && now.getTime() - +new Date(r.finished_at ?? r.created_at) < 6 * 3_600_000))
    .sort((x, y) => RANK[x.status] - RANK[y.status] || (x.status === 'queued' ? x.priority - y.priority : 0) || +new Date(y.finished_at ?? y.started_at ?? y.created_at) - +new Date(x.finished_at ?? x.started_at ?? x.created_at))
    .slice(0, 30).map((r) => ({ id: r.id, agent: r.agent, text: oneSentence(r.goal), status: r.status, at: new Date(r.finished_at ?? r.started_at ?? r.created_at).toISOString() }));
  return {
    feed, admin, paused: await allPaused(a.dal), maxWorkers: MAX_WORKERS, screens: screensFor(a), // the screens this person may watch (admins only for a signed-in site or a document)
    working: helpers.reduce((s, h) => s + h.workers.filter((w) => w.job).length, 0), waiting: helpers.reduce((s, h) => s + h.waiting.length, 0), needs: helpers.filter((h) => h.needsYou.length).length,
    lastPass: beatAt ? new Date(beatAt).toISOString() : null, usage: u ? { calls: u.calls, limit: u.limit, stopped: u.paused || (u.minutesLimit > 0 && u.minutes >= u.minutesLimit), minutes: u.minutes, minutesLimit: u.minutesLimit } : null, helpers,
  };
}

/** How many helpers have a job that did not finish in the last three days: the number on the Helpers tab. */
export async function helpersNeedCount(dal: import('../tenancy/dal.ts').TenantDal, now = new Date()): Promise<number> {
  const bad = (await dal.find<Row>('agent_tasks')).filter((r) => !r.parent_id && (r.status === 'failed' || r.status === 'stopped') && r.result?.summary !== DROPPED && now.getTime() - +new Date(r.finished_at ?? r.created_at) < 3 * DAY);
  return new Set(bad.map((r) => r.agent)).size;
}

/** Jobs that did not finish in the last three days, newest first: shown in the Inbox so a person sees them without opening the Helpers tab. */
export async function stuckJobs(dal: import('../tenancy/dal.ts').TenantDal, now = new Date()): Promise<{ id: string; agent: string; goal: string; why: string; thread: string | null }[]> {
  return (await dal.find<Row>('agent_tasks')).filter((r) => !r.parent_id && (r.status === 'failed' || r.status === 'stopped') && r.result?.summary !== DROPPED && now.getTime() - +new Date(r.finished_at ?? r.created_at) < 3 * DAY)
    .sort((x, y) => +new Date(y.finished_at ?? y.created_at) - +new Date(x.finished_at ?? x.created_at)).slice(0, 5)
    .map((r) => ({ id: r.id, agent: r.agent, goal: r.goal.slice(0, 160), why: (r.result?.summary ?? '').replace(/\s+/g, ' ').slice(0, 200), thread: r.thread_id }));
}

// --- What a person can do here ---------------------------------------------------------------------------------------------------------------------
const isHelper = (x: string): x is Agent => (AGENTS as readonly string[]).includes(x);

/** Puts a job in a helper's list. Any member may. It runs in turn, in the background, and its result is kept on the Helpers page. */
export async function addJob(a: Actor, agent: string, goal: string, priority: PriorityName = 'normal'): Promise<string> {
  if (!isHelper(agent)) throw new AccountError('Choose one of the helpers.');
  if (!(priority in PRIORITIES)) throw new AccountError('Choose how urgent it is.');
  const id = await startTask(a, agent, goal, { priority: PRIORITIES[priority] });
  await appendAudit(a.dal, { actor: a.profileId, action: 'agent_task.listed', entity: `agent_task:${id}`, after: { agent, priority } });
  return id;
}

async function waitingJob(a: Actor, id: string): Promise<Row> {
  const [t] = await a.dal.find<Row>('agent_tasks', { id });
  if (!t || t.parent_id) throw new AccountError('That job does not exist.');
  if (t.status !== 'queued') throw new AccountError('That job has already started or ended, so its place in the list cannot change.');
  if (a.role !== 'admin' && t.created_by !== a.profileId) throw new AccountError('Only the person who asked for it, or an admin, can change this job.');
  return t;
}
/** Moves a waiting job to the front ("first"), the usual place ("normal") or the back ("later"). Audited. */
export async function setPriority(a: Actor, id: string, to: string): Promise<void> {
  if (!(to in PRIORITIES)) throw new AccountError('Choose how urgent it is.');
  const t = await waitingJob(a, id), p = PRIORITIES[to as PriorityName];
  await a.dal.update('agent_tasks', { priority: p }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'agent_task.reprioritised', entity: `agent_task:${id}`, before: { priority: t.priority }, after: { priority: p } });
}
/** Takes a waiting job out of the list. A job that has started is stopped by pausing the helper, not here. */
export async function dropJob(a: Actor, id: string): Promise<void> {
  await waitingJob(a, id);
  await a.dal.update('agent_tasks', { status: 'stopped', result: { summary: DROPPED, evidence: [] }, finished_at: new Date().toISOString() }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'agent_task.dropped', entity: `agent_task:${id}` });
}
/** How many workers a helper has (admin). Jobs already running finish; the new number applies to the next ones picked up. */
export async function setWorkers(a: Actor, agent: string, n: number): Promise<void> {
  await requireAdmin(a);
  if (!isHelper(agent)) throw new AccountError('Choose one of the helpers.');
  if (!Number.isInteger(n) || n < 1 || n > MAX_WORKERS) throw new AccountError(`A helper can have between 1 and ${MAX_WORKERS} workers.`);
  const settings = ((await getOrganisation(a))?.settings ?? {}) as { workers?: Record<string, number> };
  const before = await workersOf(a.dal, agent);
  await updateOrganisation(a, { settings: { ...settings, workers: { ...(settings.workers ?? {}), [agent]: n } } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'agent.workers_set', entity: `agent:${agent}`, before: { workers: before }, after: { workers: n } });
}
