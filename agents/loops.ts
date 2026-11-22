import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { MAX_NEW_ALERTS_PER_RUN, SNOOZE_DAYS, STOP_AFTER_FAILURES } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { mayRunAutomatically } from '../config/usage.ts';
import type { Agent } from './capabilities.ts';
import { allPaused, pausedAgents } from './core.ts';

// The helpers' standing work, run as a control cycle (CLAUDE.md, Loop Engineering Operating Rules; founder, 12 Nov 2026).
//
//  1. PLAN AND STATE   Every pass is written down as a plan of steps (look, check, hand over, verify) in `loop_runs`, step by step, so a crash or a
//                      restart does not lose where it was. A pass that was cut off is closed as failed the next time round.
//  2. EXECUTE, OBSERVE A pass only ever LOOKS (through a read-only toolbox limited to the tables the loop declared) and HANDS OVER alerts. After
//                      handing over, the platform reads the alerts back from the database; what it saw is the proof stored on the run.
//  3. MAKER, CHECKER   The loop (maker) proposes findings. The engine (checker, plain code, no model, a separate step) accepts a finding only if it
//                      has a reason and a source that resolves to a real record of this organisation. A pass is "done" only with that proof.
//  4. CIRCUIT BREAKERS A loop that fails twice in a row stops and puts one alert in front of a person; it stays stopped until an admin turns it back
//                      on. A loop that needs something it does not have (a credential, an answer) throws NeedsPerson and stops at once. Nothing is
//                      retried a third time. A loop cannot send, approve or change a record: it has no tool for it.
//  5. COMPOUNDING MEMORY "Not useful" mutes that finding for good, so a mistake is not repeated; the counts show in Settings.
//
// A loop uses the model only if its `usesModel` says so: then it is off until an admin turns it on, runs under the daily ceiling and is recorded first.

export interface Finding {
  key: string;      // stable for the thing it is about, e.g. "unanswered:<message id>"
  summary: string;  // one plain line: what
  reason: string;   // one plain line: why it matters ("3 business days, no reply")
  source: string;   // "<kind>:<id>" of a real record (counterparty, price, quote, agent_task, meeting_action, mailbox): checked by the engine
  link?: string;    // where to look, a path inside the app
  draft?: string;   // prepared text, if the loop prepared any; shown, never sent
  lane?: 'decide' | 'work' | 'notes';
  urgent?: boolean;
}

// What a loop may read, in plain words. Memory, documents and anything a privacy rule keeps out are not on this list, so no loop can read them.
export const READABLE: Record<string, string> = {
  counterparties: 'clients and suppliers', chat_threads: 'chats', chat_messages: 'chat messages', quotes: 'quotes', prices: 'the price book',
  meeting_actions: 'meeting action items', workflows: 'workflows', approvals: 'approval cards', agent_tasks: 'helpers\' jobs', mailboxes: 'mailbox connection status', organisations: 'organisation settings', agent_outputs: 'what the helpers have prepared', deadlines: 'deadlines', workplace_accounts: 'files and calendar connection status',
};

export interface Scope {
  now: Date;
  deps: unknown;
  read<T = Record<string, unknown>>(table: string, where?: Record<string, unknown>): Promise<T[]>;
  lastActivity(): Promise<Map<string, Date>>; // chat id -> when it last changed
}
export interface Loop {
  id: string;           // lower case letters, digits and underscores
  agent: Agent;         // the helper it runs as; a paused helper's loops do not run
  title: string;        // plain English, shown in Settings
  goal: string;         // what it is for, one plain line
  reads: string[];      // the tables it may read (keys of READABLE); reading anything else throws
  everyMinutes: number;
  usesModel: boolean;   // true: off until an admin turns it on, counted against the daily ceiling, recorded before it starts
  repeatAfterDays?: number; // after an alert is marked done, raise the same key again once this many days have passed (default: never)
  look(s: Scope): Promise<Finding[]>;
}

// Thrown by a loop that cannot go on without a person (a missing credential, an unclear requirement): it stops at once and says why.
export class NeedsPerson extends Error {}

const REGISTRY = new Map<string, Loop>();
export function registerLoop(l: Loop): () => void {
  if (!/^[a-z][a-z0-9_]*$/.test(l.id)) throw new Error(`"${l.id}" is not a good loop name.`);
  if (REGISTRY.has(l.id)) throw new Error(`The loop ${l.id} is already registered.`);
  if (!(l.everyMinutes >= 1)) throw new Error('A loop runs at most once a minute.');
  const bad = l.reads.find((t) => !(t in READABLE));
  if (bad) throw new Error(`A loop may not read ${bad}.`);
  REGISTRY.set(l.id, l);
  return () => void REGISTRY.delete(l.id); // for tests
}
export const registeredLoops = () => [...REGISTRY.values()];

const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const switches = (s: unknown) => ((s as { loops?: Record<string, boolean> } | null)?.loops ?? {});
const isOn = (l: Loop, set: Record<string, boolean>) => set[l.id] ?? !l.usesModel;
const ms = (d: Date | string | null) => (d ? new Date(d).getTime() : 0);

export interface RunRow { id: string; seq: string | number; loop: string; status: 'running' | 'done' | 'failed' | 'stopped' | 'reset'; steps: { name: string; ok: boolean; note: string }[]; found: number; raised: number; error: string | null; started_at: Date | string; ended_at: Date | string | null }
const runsOf = async (dal: TenantDal, id: string) => (await dal.find<RunRow>('loop_runs', { loop: id })).sort((x, y) => Number(x.seq) - Number(y.seq));
// Stopped means a person has to look: the latest run is a stop, and nobody has turned the loop back on since (that writes a 'reset').
const isStopped = (runs: RunRow[]) => runs.at(-1)?.status === 'stopped';

export interface LoopState { id: string; title: string; agent: Agent; goal: string; reads: string[]; usesModel: boolean; on: boolean; stopped: boolean; dismissed: number; last: { status: string; at: Date | string } | null }
export async function loopStates(a: Actor): Promise<LoopState[]> {
  const set = switches((await getOrganisation(a))?.settings);
  const alerts = await a.dal.find<AlertRow>('loop_alerts');
  return Promise.all(registeredLoops().map(async (l) => {
    const runs = await runsOf(a.dal, l.id), last = runs.filter((r) => r.status !== 'reset').at(-1);
    return { id: l.id, title: l.title, agent: l.agent, goal: l.goal, reads: l.reads.map((t) => READABLE[t]), usesModel: l.usesModel, on: isOn(l, set), stopped: isStopped(runs), dismissed: alerts.filter((x) => x.loop === l.id && x.status === 'dismissed').length, last: last ? { status: last.status, at: last.started_at } : null };
  }));
}

// Turning a loop on (or off) is an admin's call, audited. Turning it on also clears a stop: the person has looked.
export async function setLoopOn(a: Actor, id: string, on: boolean): Promise<void> {
  await requireAdmin(a);
  if (!REGISTRY.has(id)) throw new AccountError('unknown check');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, loops: { ...switches(settings), [id]: on } } });
  if (isStopped(await runsOf(a.dal, id))) await a.dal.insert('loop_runs', { id: randomUUID(), loop: id, status: 'reset', steps: [], found: 0, raised: 0, started_at: new Date().toISOString(), ended_at: new Date().toISOString() });
  await appendAudit(a.dal, { actor: a.profileId, action: 'loop.switched', entity: `loop:${id}`, after: { on } });
}

export interface AlertRow { bumped_at?: Date | string | null; times?: number; id: string; loop: string; agent: string; key: string; summary: string; reason: string; source: string; link: string | null; draft: string | null; lane: 'decide' | 'work' | 'notes'; urgent: boolean; status: 'open' | 'done' | 'dismissed'; snooze_until: Date | string | null; raised_at: Date | string; resolved_at: Date | string | null }

/** When this alert last asked for attention: first raised, brought up again, or woken from a snooze. The newest of those decides where it sits. */
export const alertAt = (x: Pick<AlertRow, 'raised_at' | 'bumped_at' | 'snooze_until'>, now = new Date()) => Math.max(ms(x.raised_at), ms(x.bumped_at ?? null), ms(x.snooze_until) <= now.getTime() ? ms(x.snooze_until) : 0);

// Alerts a person should see now: open, and not snoozed. Urgent first, then the one that asked for attention most recently (a repeat brings the original up, it does not make a new one).
export async function alertsFor(a: Actor, now = new Date()): Promise<AlertRow[]> {
  return (await a.dal.find<AlertRow>('loop_alerts', { status: 'open' }))
    .filter((x) => ms(x.snooze_until) <= now.getTime())
    .sort((x, y) => Number(y.urgent) - Number(x.urgent) || alertAt(y, now) - alertAt(x, now));
}

// Done closes it; snooze hides it for a few days; "not useful" closes it and mutes that finding for good (step 5, compounding memory). Anyone may; audited.
export async function resolveAlert(a: Actor, id: string, verb: 'done' | 'snooze' | 'dismiss', now = new Date()): Promise<void> {
  const [row] = await a.dal.find<AlertRow>('loop_alerts', { id });
  if (!row || row.status !== 'open') throw new AccountError('That alert is not open.');
  if (verb === 'snooze') await a.dal.update('loop_alerts', { snooze_until: new Date(now.getTime() + SNOOZE_DAYS * 86_400_000).toISOString() }, { id, status: 'open' });
  else await a.dal.update('loop_alerts', { status: verb === 'done' ? 'done' : 'dismissed', resolved_at: now.toISOString(), resolved_by: a.profileId }, { id, status: 'open' });
  await appendAudit(a.dal, { actor: a.profileId, action: { done: 'loop.alert_done', snooze: 'loop.alert_snoozed', dismiss: 'loop.alert_dismissed' }[verb], entity: `loop_alert:${id}`, source: row.source, after: { loop: row.loop, key: row.key } });
}

// --- the checker: plain code, no model -------------------------------------------------------------------------------------------------------
const SOURCES: Record<string, [string, string]> = {
  counterparty: ['counterparties', 'id'], price: ['prices', 'id'], quote: ['quotes', 'id'], agent_task: ['agent_tasks', 'id'], meeting_action: ['meeting_actions', 'id'], mailbox: ['mailboxes', 'connection_id'], workflow: ['workflows', 'id'], source_document: ['source_documents', 'id'], goal: ['goals', 'id'], agent_output: ['agent_outputs', 'id'], deadline: ['deadlines', 'id'], money_record: ['money_records', 'id'], connection: ['integration_connections', 'id'], filing: ['filing_codes', 'id'],
};
async function problem(dal: TenantDal, f: Finding): Promise<string | null> {
  if (!f.key?.trim() || !f.summary?.trim() || !f.reason?.trim() || !f.source?.trim()) return 'a finding needs a key, a summary, a reason and a source';
  if (f.draft !== undefined && (typeof f.draft !== 'string' || f.draft.length > 4000)) return 'the draft is too long';
  if (f.link !== undefined && !/^\/[\w\-./?=&%#]*$/.test(f.link)) return 'the link is not a place inside the app';
  const m = f.source.match(/^([a-z_]+):([0-9a-f-]{36})$/), t = m && SOURCES[m[1]];
  if (!m || !t) return `the source "${f.source}" is not a record kind a check may cite`;
  return (await dal.find(t[0], { [t[1]]: m[2] })).length ? null : `the source "${f.source}" is not a record of this organisation`;
}

async function insertAlert(dal: TenantDal, l: { id: string; agent: Agent }, f: Finding): Promise<string> {
  const id = randomUUID();
  await dal.insert('loop_alerts', { id, loop: l.id, agent: l.agent, key: f.key, summary: f.summary.trim().slice(0, 300), reason: f.reason.trim().slice(0, 300), source: f.source, link: f.link ?? null, draft: f.draft ?? null, lane: f.lane ?? 'work', urgent: !!f.urgent });
  await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.raised', entity: `loop_alert:${id}`, source: f.source, after: { loop: l.id, key: f.key } });
  return id;
}

/** The same finding came up again: the original alert is brought back and to the top, with its words refreshed. No second alert is made. */
async function bumpAlert(dal: TenantDal, row: AlertRow, f: Finding, now: Date, who: { id: string; agent: Agent }): Promise<string> {
  await dal.update('loop_alerts', { status: 'open', resolved_at: null, resolved_by: null, snooze_until: null, summary: f.summary.trim().slice(0, 300), reason: f.reason.trim().slice(0, 300), link: f.link ?? null, draft: f.draft ?? null, urgent: !!f.urgent, bumped_at: now.toISOString(), times: (row.times ?? 1) + 1 }, { id: row.id });
  await appendAudit(dal, { actor: `agent:${who.agent}`, action: 'loop.raised', entity: `loop_alert:${row.id}`, source: f.source, after: { loop: who.id, key: f.key, again: true } });
  return row.id;
}

// For a check that is triggered by an event (a mail arriving) instead of a timer: the same checker and the same one-alert-per-thing rule, no pass of its own.
export async function raiseAlert(dal: TenantDal, who: { id: string; agent: Agent }, f: Finding): Promise<string | null> {
  const why = await problem(dal, f);
  if (why) throw new Error(why);
  const same = (await dal.find<AlertRow>('loop_alerts', { loop: who.id })).filter((x) => x.key === f.key);
  const open = same.find((x) => x.status === 'open');
  if (open) { await bumpAlert(dal, open, f, new Date(), who); return null; } // already there: brought to the top, nothing new
  if (same.length) return null;
  return insertAlert(dal, who, f);
}

// Dedupe and memory: not while one is open or snoozed, never after a person said it was not useful, and after "done" only if the loop asks to repeat.
function wanted(l: Loop, mine: AlertRow[], f: Finding, now: Date): boolean {
  const same = mine.filter((x) => x.key === f.key).sort((x, y) => ms(y.raised_at) - ms(x.raised_at));
  if (same.some((x) => x.status === 'dismissed')) return false;
  const last = same[0];
  return !last || (last.status === 'done' && !!l.repeatAfterDays && ms(last.resolved_at) + l.repeatAfterDays * 86_400_000 <= now.getTime());
}

function scopeFor(dal: TenantDal, l: Loop, now: Date, deps: unknown): Scope {
  return {
    now, deps,
    async read(table, where) {
      if (!l.reads.includes(table)) throw new Error(`The check "${l.id}" may not read ${table}.`);
      return (await dal.find(table, where)) as never;
    },
    async lastActivity() {
      if (!l.reads.includes('chat_messages')) throw new Error(`The check "${l.id}" may not read chat_messages.`);
      return new Map((await dal.threadActivity()).map((x) => [x.thread_id, new Date(x.last)]));
    },
  };
}

// For the one-minute sweep. Returns how many alerts were raised. Never throws.
const lastRun = new Map<string, number>();
export async function runLoops(dal: TenantDal, deps: unknown, now = new Date()): Promise<number> {
  const loops = registeredLoops();
  if (!loops.length || (await allPaused(dal))) return 0; // the big red button
  const set = switches((await getOrganisation(system(dal)))?.settings), paused = await pausedAgents(system(dal));
  let raised = 0;
  for (const l of loops) {
    if (paused.includes(l.agent) || !isOn(l, set)) continue;
    const runs = await runsOf(dal, l.id);
    // A pass that was cut off (a crash, a restart) is closed as failed, so it counts toward the breaker; one still running is left alone.
    for (const r of runs) if (r.status === 'running' && now.getTime() - ms(r.started_at) > 15 * 60_000) { await dal.update('loop_runs', { status: 'failed', error: 'interrupted', ended_at: now.toISOString() }, { id: r.id }); r.status = 'failed'; r.error = 'interrupted'; }
    if (isStopped(runs) || runs.at(-1)?.status === 'running') continue; // a person has to look first, or it is still going
    // A plain loop is cheap to repeat after a restart; a model loop's last start is read back so a restart cannot repeat (and spend) it at once.
    const last = l.usesModel ? Math.max(0, ...runs.filter((r) => r.status !== 'reset').map((r) => ms(r.started_at))) : lastRun.get(`${dal.tenantId}:${l.id}`) ?? 0;
    if (now.getTime() - last < l.everyMinutes * 60_000) continue;
    if (l.usesModel && !(await mayRunAutomatically(dal, now))) continue;
    lastRun.set(`${dal.tenantId}:${l.id}`, now.getTime());

    // 1. the plan, written down as it goes. A model loop is recorded before it starts; a plain loop that finds nothing writes nothing.
    const run: RunRow = { id: randomUUID(), seq: 0, loop: l.id, status: 'running', steps: [], found: 0, raised: 0, error: null, started_at: now.toISOString(), ended_at: null };
    let saved = false;
    const save = async (patch: Partial<RunRow> = {}) => {
      Object.assign(run, patch);
      if (!saved) { await dal.insert('loop_runs', { id: run.id, loop: l.id, status: run.status, steps: run.steps, found: run.found, raised: run.raised, error: run.error, started_at: run.started_at, ended_at: run.ended_at }); saved = true; }
      else await dal.update('loop_runs', { status: run.status, steps: run.steps, found: run.found, raised: run.raised, error: run.error, ended_at: run.ended_at }, { id: run.id });
    };
    if (l.usesModel) await save();
    const stepDone = (name: string, note: string, ok = true) => void run.steps.push({ name, ok, note });
    try {
      // 2. look (read-only toolbox)
      const found = await l.look(scopeFor(dal, l, now, deps));
      run.found = found.length; stepDone('look', `${found.length} found`);
      // 3. check (the maker's findings are judged by code that is not the maker)
      const good: Finding[] = [], rejected: string[] = [];
      for (const f of found) { const why = await problem(dal, f); if (why) rejected.push(why); else good.push(f); }
      stepDone('check', `${good.length} accepted${rejected.length ? `, ${rejected.length} rejected (${[...new Set(rejected)].slice(0, 3).join('; ')})` : ''}`, !rejected.length);
      // hand over: dedupe, remembered mutes, the cap
      const mine = await dal.find<AlertRow>('loop_alerts', { loop: l.id });
      const ids: string[] = [], seen = new Set<string>();
      for (const f of good) {
        if (seen.has(f.key) || !wanted(l, mine, f, now)) continue;
        seen.add(f.key);
        if (ids.length >= MAX_NEW_ALERTS_PER_RUN) { await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.capped', entity: `loop:${l.id}`, after: { found: found.length, raised: ids.length } }); break; }
        const before = mine.filter((x) => x.key === f.key).sort((x, y) => ms(y.raised_at) - ms(x.raised_at))[0];
        ids.push(before ? await bumpAlert(dal, before, f, now, l) : await insertAlert(dal, l, f)); // a done alert that is due again is reopened, not copied
      }
      stepDone('hand over', `${ids.length} new alert${ids.length === 1 ? '' : 's'}`);
      // 4. verify: read them back. This is the proof; the loop's own count is not.
      const back = (await dal.find<AlertRow>('loop_alerts', { loop: l.id })).filter((x) => ids.includes(x.id) && x.status === 'open' && x.source);
      if (back.length !== ids.length) throw new Error(`verification failed: ${ids.length} handed over, ${back.length} found again`);
      stepDone('verify', `${back.length} read back with their sources`);
      raised += ids.length;
      if (run.found || run.steps.some((s) => !s.ok) || saved || runs.at(-1)?.status === 'failed') await save({ status: 'done', raised: ids.length, ended_at: new Date().toISOString() });
    } catch (e) {
      const needs = e instanceof NeedsPerson, error = String(e instanceof Error ? e.message : e).slice(0, 300);
      stepDone('stop', error, false);
      // 5. circuit breaker: a NeedsPerson stops at once; anything else gets one more turn, then stops. Nothing is tried a third time.
      const failedBefore = runs.filter((r) => r.status !== 'reset').slice(-(STOP_AFTER_FAILURES - 1)).filter((r) => r.status === 'failed').length;
      const stop = needs || failedBefore >= STOP_AFTER_FAILURES - 1;
      await save({ status: stop ? 'stopped' : 'failed', error, ended_at: new Date().toISOString() });
      await appendAudit(dal, { actor: `agent:${l.agent}`, action: stop ? 'loop.stopped' : 'loop.failed', entity: `loop:${l.id}`, after: { error } });
      if (stop) {
        await insertAlert(dal, l, { key: `stopped:${l.id}:${run.id}`, source: `loop:${l.id}`, lane: 'decide', urgent: true,
          summary: needs ? `The check "${l.title}" needs a person` : `The check "${l.title}" stopped after failing ${STOP_AFTER_FAILURES} times`,
          reason: `${error} It stays stopped until an admin looks and turns it back on in Settings.`, link: '/business' });
      }
    }
  }
  return raised;
}
