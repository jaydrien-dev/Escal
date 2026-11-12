import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { MAX_NEW_ALERTS_PER_RUN, SNOOZE_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { mayRunAutomatically } from '../workflows/usage.ts';
import type { Agent } from './capabilities.ts';
import { pausedAgents } from './core.ts';

// The shared skeleton for the helpers' recurring checks (founder, 12 Nov 2026). A loop belongs to one helper and follows one pattern:
// LOOK at the records, DECIDE what is worth a person's time, PREPARE the reason (and a draft if it needs one), HAND OVER one alert in the Inbox, STOP.
// A loop never sends, approves or changes a record: the most it does is put a card in front of a person. Quiet by default (a pass that finds nothing
// writes nothing), once per thing (a finding has a key; the same key is not raised again while its alert is open or snoozed), capped per pass,
// switchable per organisation, and paused with its helper. A loop that uses the model is off until an admin turns it on, runs under the daily
// ceiling, and writes down each run, so its spend is visible. Which loops exist is decided helper by helper: this file only runs them.

export interface Finding {
  key: string;      // stable for the thing it is about, e.g. "stuck:<client id>:<stage>"; the same key is never raised twice at once
  summary: string;  // one plain line: what
  reason: string;   // one plain line: why it matters ("6 days with no reply")
  source: string;   // the record it rests on ("counterparty:<id>"): no alert without one
  link?: string;    // where to look, a path inside the app
  draft?: string;   // prepared text, if the loop prepared any; shown, never sent
  lane?: 'decide' | 'work' | 'notes'; // where it sits in the Inbox (default work)
  urgent?: boolean; // shown warm on the overview
}
export interface Loop {
  id: string;           // lower case letters, digits and underscores
  agent: Agent;         // the helper it runs as; a paused helper's loops do not run
  title: string;        // plain English, shown in Settings
  everyMinutes: number; // how often a pass is due
  usesModel: boolean;   // true: off until an admin turns it on, counted against the daily ceiling
  repeatAfterDays?: number; // after an alert is marked done, raise the same key again once this many days have passed (default: never)
  look(c: { dal: TenantDal; now: Date; deps: unknown }): Promise<Finding[]>;
}

const REGISTRY = new Map<string, Loop>();
export function registerLoop(l: Loop): () => void {
  if (!/^[a-z][a-z0-9_]*$/.test(l.id)) throw new Error(`"${l.id}" is not a good loop name.`);
  if (REGISTRY.has(l.id)) throw new Error(`The loop ${l.id} is already registered.`);
  if (!(l.everyMinutes >= 1)) throw new Error('A loop runs at most once a minute.');
  REGISTRY.set(l.id, l);
  return () => void REGISTRY.delete(l.id); // for tests
}
export const registeredLoops = () => [...REGISTRY.values()];

const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const switches = (s: unknown) => ((s as { loops?: Record<string, boolean> } | null)?.loops ?? {});
const isOn = (l: Loop, set: Record<string, boolean>) => set[l.id] ?? !l.usesModel;

export interface LoopState { id: string; title: string; agent: Agent; usesModel: boolean; on: boolean }
export async function loopStates(a: Actor): Promise<LoopState[]> {
  const set = switches((await getOrganisation(a))?.settings);
  return registeredLoops().map((l) => ({ id: l.id, title: l.title, agent: l.agent, usesModel: l.usesModel, on: isOn(l, set) }));
}

export async function setLoopOn(a: Actor, id: string, on: boolean): Promise<void> {
  await requireAdmin(a);
  if (!REGISTRY.has(id)) throw new AccountError('unknown check');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, loops: { ...switches(settings), [id]: on } } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'loop.switched', entity: `loop:${id}`, after: { on } });
}

export interface AlertRow { id: string; loop: string; agent: string; key: string; summary: string; reason: string; source: string; link: string | null; draft: string | null; lane: 'decide' | 'work' | 'notes'; urgent: boolean; status: 'open' | 'done'; snooze_until: Date | string | null; raised_at: Date | string; resolved_at: Date | string | null }
const ms = (d: Date | string | null) => (d ? new Date(d).getTime() : 0);

// Alerts a person should see now: open, and not snoozed. Urgent first, then the oldest.
export async function alertsFor(a: Actor, now = new Date()): Promise<AlertRow[]> {
  return (await a.dal.find<AlertRow>('loop_alerts', { status: 'open' }))
    .filter((x) => ms(x.snooze_until) <= now.getTime())
    .sort((x, y) => Number(y.urgent) - Number(x.urgent) || ms(x.raised_at) - ms(y.raised_at));
}

// "Done" closes it; "snooze" hides it for a few days and it comes back if it is still open. Anyone in the organisation may; both are audited.
export async function resolveAlert(a: Actor, id: string, verb: 'done' | 'snooze', now = new Date()): Promise<void> {
  const [row] = await a.dal.find<AlertRow>('loop_alerts', { id });
  if (!row || row.status !== 'open') throw new AccountError('That alert is not open.');
  if (verb === 'done') await a.dal.update('loop_alerts', { status: 'done', resolved_at: now.toISOString(), resolved_by: a.profileId }, { id, status: 'open' });
  else await a.dal.update('loop_alerts', { snooze_until: new Date(now.getTime() + SNOOZE_DAYS * 86_400_000).toISOString() }, { id, status: 'open' });
  await appendAudit(a.dal, { actor: a.profileId, action: verb === 'done' ? 'loop.alert_done' : 'loop.alert_snoozed', entity: `loop_alert:${id}`, source: row.source, after: { loop: row.loop } });
}

async function raise(dal: TenantDal, l: Loop, found: Finding[], now: Date): Promise<number> {
  const mine = await dal.find<AlertRow>('loop_alerts', { loop: l.id });
  const seen = new Set<string>();
  let n = 0;
  for (const f of found) {
    if (!f.key || !f.summary?.trim() || !f.reason?.trim() || !f.source?.trim() || seen.has(f.key)) continue; // no orphan alerts: a source and a reason are required
    seen.add(f.key);
    const last = mine.filter((x) => x.key === f.key).sort((x, y) => ms(y.raised_at) - ms(x.raised_at))[0];
    if (last && (last.status === 'open' || !l.repeatAfterDays || ms(last.resolved_at) + l.repeatAfterDays * 86_400_000 > now.getTime())) continue;
    if (n >= MAX_NEW_ALERTS_PER_RUN) { await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.capped', entity: `loop:${l.id}`, after: { found: found.length, raised: n } }); break; }
    const id = randomUUID();
    await dal.insert('loop_alerts', { id, loop: l.id, agent: l.agent, key: f.key, summary: f.summary.trim().slice(0, 300), reason: f.reason.trim().slice(0, 300), source: f.source, link: f.link ?? null, draft: f.draft ?? null, lane: f.lane ?? 'work', urgent: !!f.urgent });
    await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.raised', entity: `loop_alert:${id}`, source: f.source, after: { loop: l.id, key: f.key } });
    n++;
  }
  return n;
}

// For the one-minute sweep. Returns how many alerts were raised. Never throws: a loop that fails is written down and tried again at its next turn.
const lastRun = new Map<string, number>();
export async function runLoops(dal: TenantDal, deps: unknown, now = new Date()): Promise<number> {
  const loops = registeredLoops();
  if (!loops.length) return 0;
  const org = await getOrganisation(system(dal));
  const set = switches(org?.settings), paused = await pausedAgents(system(dal));
  let raised = 0;
  for (const l of loops) {
    if (paused.includes(l.agent) || !isOn(l, set)) continue;
    const k = `${dal.tenantId}:${l.id}`;
    // A model loop's last run is written down, so a restart cannot make it run (and spend) again at once; a plain loop is cheap to repeat.
    const last = l.usesModel
      ? Math.max(0, ...(await dal.find<{ at: Date | string }>('audit_log', { action: 'loop.ran', entity: `loop:${l.id}` })).map((e) => ms(e.at)))
      : lastRun.get(k) ?? 0;
    if (now.getTime() - last < l.everyMinutes * 60_000) continue;
    if (l.usesModel && !(await mayRunAutomatically(dal, now))) continue;
    lastRun.set(k, now.getTime());
    let error: string | undefined, n = 0;
    try { n = await raise(dal, l, await l.look({ dal, now, deps }), now); }
    catch (e) { error = String(e instanceof Error ? e.message : e).slice(0, 200); await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.failed', entity: `loop:${l.id}`, after: { error } }); }
    if (l.usesModel) await appendAudit(dal, { actor: `agent:${l.agent}`, action: 'loop.ran', entity: `loop:${l.id}`, after: { raised: n, ...(error && { error }) } });
    raised += n;
  }
  return raised;
}
