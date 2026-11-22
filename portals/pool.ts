import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import type { MachineSession } from './runner.ts';
import { closeScreen } from './screens.ts';

// One browser machine, and so one screen, for all of a helper task's jobs on sites (founder, 15 Nov 2026: "keep it under one screen, for one agent"; before, every site job booted its own machine and
// opened its own tab, 10 to 20 seconds each). When a job ends and the helper may well want another page, its machine is kept here, tied to the helper's task; the next job on a site for the same task
// takes it, goes to the new address (the browser's one-site rules are reset for that site, cookies cleared) and carries on, on the same screen. The machine is let go when the task ends, when the job
// ended badly or was stopped, when nobody asks for it for two minutes, or when its own life runs out (see LIFE_MS). Only a machine that can switch sites is kept.
export const poolLimits = { idleMs: 120_000, warmIdleMs: 60_000 /* a blank browser nobody asked for is let go after this */ };
export interface Held { m: MachineSession; screenId: string | null /* null: made ready but no job has used it yet, so it has no screen */; counted: number /* the machine seconds already counted against earlier jobs */ }
interface Entry extends Held { a: Actor; timer: NodeJS.Timeout }
const pool = new Map<string, Entry>();
const key = (a: Actor, taskId: string) => `${a.dal.tenantId}:${taskId}`;

/** Takes the task's kept machine, if it has one (it is then busy: the pool does not hold it any more). */
export async function takeHeld(a: Actor, taskId: string): Promise<Held | undefined> {
  await warming.get(key(a, taskId)); // a browser still being made ready for this task: wait for it (it is quicker than starting another)
  const e = pool.get(key(a, taskId)); if (!e) return undefined;
  clearTimeout(e.timer); pool.delete(key(a, taskId));
  return { m: e.m, screenId: e.screenId, counted: e.counted };
}
/** Keeps a machine for the task's next job. */
export function holdMachine(a: Actor, taskId: string, h: Held, idleMs = poolLimits.idleMs): void {
  if (pool.has(key(a, taskId))) void releaseHeld(a, taskId); // never two for one task (should not happen: the jobs are queued)
  const timer = setTimeout(() => void releaseHeld(a, taskId), idleMs); timer.unref();
  pool.set(key(a, taskId), { ...h, a, timer });
}
/** Lets the task's kept machine go: its screen ends (leaving its last picture) and the machine is destroyed. */
export async function releaseHeld(a: Actor, taskId: string): Promise<void> {
  const e = pool.get(key(a, taskId)); if (!e) return;
  clearTimeout(e.timer); pool.delete(key(a, taskId));
  if (e.screenId) await closeScreen(e.a, e.screenId);
  else await recordUnused(e.a, e.m.seconds()); // made ready and never used: its minutes are still counted and shown
  await e.m.stop().catch(() => undefined);
}
/** A blank browser that no job used: a line in Runs and in the daily computer minutes, so what it cost is never hidden. */
async function recordUnused(a: Actor, seconds: number): Promise<void> {
  const id = randomUUID();
  await a.dal.insert('portal_runs', { id, kind: 'portal', portal_id: null, goal: 'A browser was made ready but not needed', requested_by: 'system:warm', task_id: null, thread_id: null, how: 'model' }).catch(() => undefined);
  await a.dal.update('portal_runs', { status: 'stopped', sandbox_seconds: Math.round(seconds), finished_at: new Date().toISOString() }, { id }).catch(() => undefined);
}

const warming = new Map<string, Promise<void>>();
/** Starts a blank browser for a helper task now, while the helper is still deciding what to do; the task's first site job takes it. If the job never comes it is let go after a minute. */
export function prewarm(a: Actor, taskId: string, make: () => Promise<MachineSession>): void {
  const k = key(a, taskId);
  if (pool.has(k) || warming.has(k)) return;
  const p = make().then((m) => { holdMachine(a, taskId, { m, screenId: null, counted: 0 }, poolLimits.warmIdleMs); }, () => undefined).finally(() => { warming.delete(k); });
  warming.set(k, p);
}
export const heldCount = () => pool.size;

// A helper may ask for several site jobs in ONE turn (the five pages of a list, say). They cannot share a machine at the same moment, so a task's site jobs are done one after another, on its one machine
// and one screen, in the order asked.
const chains = new Map<string, Promise<void>>();
export function oneAtATime<T>(a: Actor, taskId: string | undefined, f: () => Promise<T>): Promise<T> {
  if (!taskId) return f();
  const k = key(a, taskId), run = (chains.get(k) ?? Promise.resolve()).then(f);
  const tail = run.then(() => undefined, () => undefined);
  chains.set(k, tail); void tail.then(() => { if (chains.get(k) === tail) chains.delete(k); });
  return run;
}
