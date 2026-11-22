import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { addPortal } from '../portals/portals.ts';
import { heldCount, poolLimits, releaseHeld } from '../portals/pool.ts';
import { runPortal, type Machine, type MachineSession } from '../portals/runner.ts';
import { currentRun, frameOf, screensFor } from '../portals/screens.ts';
import { storage } from './fixtures.ts';
import { appDb, org } from './helpers.ts';

// One browser machine and one screen for all of a helper task's site jobs (founder, 15 Nov 2026: "keep it under one screen, for one agent"). The machine here is a script that records what it was
// asked, and the "model" finishes at once: nothing is spent. What is tested is what the platform does: when a machine is started, kept, reused, counted and let go.
process.env.CREDENTIAL_KEY = Buffer.alloc(32, 7).toString('base64');
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const done = async () => JSON.stringify({ action: 'done', answer: 'Read it.' });
function fake(o: { canNavigate?: boolean } = {}) {
  const log: string[] = []; let started = 0;
  const machine: Machine = {
    async start(site) {
      const n = ++started; log.push(`start#${n}:${site.url}`);
      const s: MachineSession = {
        snapshot: async () => ({ url: '/', title: 't', text: 'a page', elements: [] }), act: async () => 'ok', files: async () => [], blocked: async () => [], seconds: () => 10 * n,
        stop: async () => { log.push(`stop#${n}`); },
        view: { screenshot: async () => ({ jpeg: JPEG, width: 1280, height: 800, url: '/' }), input: async () => undefined, takeover: async () => undefined, size: { width: 1280, height: 800 } },
        ...(o.canNavigate === false ? {} : { navigate: async (x: { url: string }) => { log.push(`navigate#${n}:${x.url}`); } }),
      };
      return s;
    },
  };
  return { machine, log };
}
async function setup() {
  const db = await appDb(), o = await org(db), a = o.actor;
  const site = (name: string, url: string) => addPortal(a, { name, url, username: 'u', password: 'p', understood: true });
  return { a, st: storage(), one: await site('Alpha site', 'https://alpha.example.test/login'), two: await site('Beta site', 'https://beta.example.test/login') };
}
const job = (s: Awaited<ReturnType<typeof setup>>, f: ReturnType<typeof fake>, portal: string, taskId: string) =>
  runPortal(s.a, { machine: f.machine, st: s.st, decide: done }, { portal, goal: 'Read the page', requestedBy: 'agent:research', taskId, threadId: randomUUID() });

test('a helper task keeps one machine and one screen for its site jobs: the second job goes to the new site on the same machine, and the screen follows it', async () => {
  const s = await setup(), f = fake(), task = randomUUID();
  const first = await job(s, f, 'Alpha site', task);
  expect(f.log).toEqual(['start#1:https://alpha.example.test/login']); // kept, not stopped
  const base = heldCount() - 1; // machines other tests left kept
  expect(heldCount()).toBe(base + 1);
  const [screen] = screensFor(s.a);
  expect(screen).toMatchObject({ title: 'Alpha site', agent: 'research' }); expect(currentRun(s.a, screen.runId)).toBe(first.runId);
  const second = await job(s, f, 'Beta site', task);
  expect(f.log, 'no second machine: the kept one navigates').toEqual(['start#1:https://alpha.example.test/login', 'navigate#1:https://beta.example.test/login']);
  const after = screensFor(s.a);
  expect(after, 'still ONE screen for the helper').toHaveLength(1); expect(after[0].runId).toBe(screen.runId); expect(after[0].title).toBe('Beta site');
  expect(currentRun(s.a, screen.runId), 'Stop reaches the job running now').toBe(second.runId);
  // the machine's seconds are counted once across the jobs, not again for each
  const runs = await s.a.dal.find<{ id: string; sandbox_seconds: number }>('portal_runs');
  expect(Number(runs.find((r) => r.id === first.runId)!.sandbox_seconds)).toBe(10); expect(Number(runs.find((r) => r.id === second.runId)!.sandbox_seconds)).toBe(0);
  await releaseHeld(s.a, task); // the task ended
  expect(f.log.at(-1)).toBe('stop#1'); expect(screensFor(s.a)).toEqual([]); expect(heldCount()).toBe(base);
  expect(await frameOf(s.a, screen.runId), 'the screen leaves its last picture').toMatchObject({ gone: true, last: JPEG.toString('base64') });
});

test('another task gets its own machine; a job with no task, or on a machine that cannot switch sites, is not kept; a job that fails lets its machine go', async () => {
  const s = await setup(), f = fake();
  await job(s, f, 'Alpha site', randomUUID()); await job(s, f, 'Alpha site', randomUUID());
  expect(f.log.filter((x) => x.startsWith('start'))).toHaveLength(2); expect(screensFor(s.a)).toHaveLength(2); // two tasks, two screens
  await releaseHeld(s.a, 'nope'); // letting go of nothing does nothing
  const g = fake({ canNavigate: false }), t = randomUUID();
  await job(s, g, 'Alpha site', t);
  expect(g.log).toEqual(['start#1:https://alpha.example.test/login', 'stop#1']); // cannot be reused: destroyed at the end of the job
  const bad = fake();
  await expect(runPortal(s.a, { machine: bad.machine, st: s.st, decide: async () => { throw new Error('the model broke'); } }, { portal: 'Alpha site', goal: 'x', requestedBy: 'agent:research', taskId: randomUUID() })).resolves.toMatchObject({ status: 'failed' });
  expect(bad.log.at(-1)).toBe('stop#1');
});

test('a kept machine nobody asks for is let go after a while, and the end of the helper task lets it go too', async () => {
  const s = await setup(), f = fake(), keepIdle = poolLimits.idleMs;
  poolLimits.idleMs = 60;
  try {
    const base = heldCount();
    await job(s, f, 'Alpha site', randomUUID());
    expect(heldCount()).toBe(base + 1);
    for (let i = 0; i < 50 && heldCount() > base; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(heldCount()).toBe(base); expect(f.log.at(-1)).toBe('stop#1'); expect(screensFor(s.a)).toEqual([]);
  } finally { poolLimits.idleMs = keepIdle; }
});

test('several site jobs asked for at the SAME moment (a helper does that) run one after another on the one machine: one machine, one screen, never two at once', async () => {
  const s = await setup(), task = randomUUID();
  const log: string[] = []; let live = 0, most = 0, started = 0;
  const machine: Machine = {
    async start(site) {
      started++; log.push(`start:${site.url}`);
      const m: MachineSession = {
        snapshot: async () => { live++; most = Math.max(most, live); await new Promise((ok) => setTimeout(ok, 30)); live--; return { url: '/', title: 't', text: 'a page', elements: [] }; },
        act: async () => 'ok', files: async () => [], blocked: async () => [], seconds: () => 5, stop: async () => { log.push('stop'); },
        view: { screenshot: async () => ({ jpeg: JPEG, width: 1280, height: 800, url: '/' }), input: async () => undefined, takeover: async () => undefined, size: { width: 1280, height: 800 } },
        navigate: async (x: { url: string }) => { log.push(`navigate:${x.url}`); },
      };
      return m;
    },
  };
  const go = (portal: string) => runPortal(s.a, { machine, st: s.st, decide: done }, { portal, goal: 'Read it', requestedBy: 'agent:research', taskId: task, threadId: randomUUID() });
  const { oneAtATime } = await import('../portals/pool.ts');
  const runs = await Promise.all(['Alpha site', 'Beta site', 'Alpha site', 'Beta site', 'Alpha site'].map((p) => oneAtATime(s.a, task, () => go(p))));
  expect(runs.every((r) => r.status === 'done')).toBe(true);
  expect(started, 'one machine for all five').toBe(1); expect(most, 'never two jobs on it at once').toBe(1);
  expect(log.filter((x) => x.startsWith('navigate'))).toHaveLength(4);
  expect(screensFor(s.a)).toHaveLength(1);
  await releaseHeld(s.a, task); expect(log.at(-1)).toBe('stop');
});

test('a blank browser is made ready while the helper is still deciding: the first site job takes it (no second machine) and the screen opens then; one nobody uses is let go and its minutes are recorded', async () => {
  const { prewarm } = await import('../portals/pool.ts');
  const s = await setup(), log: string[] = []; let made = 0;
  const blank = (): MachineSession => {
    const n = ++made;
    return {
      snapshot: async () => ({ url: '/', title: 't', text: 'a page', elements: [] }), act: async () => 'ok', files: async () => [], blocked: async () => [], seconds: () => 7,
      stop: async () => { log.push(`stop#${n}`); }, navigate: async (x: { url: string }) => { log.push(`navigate#${n}:${x.url}`); },
      view: { screenshot: async () => ({ jpeg: JPEG, width: 1280, height: 800, url: '/' }), input: async () => undefined, takeover: async () => undefined, size: { width: 1280, height: 800 } },
    };
  };
  const machine: Machine = { start: async () => { throw new Error('a new machine must not be started: the blank one is there'); }, warm: async () => { log.push('warm'); await new Promise((ok) => setTimeout(ok, 40)); return blank(); } };
  const task = randomUUID();
  prewarm(s.a, task, () => machine.warm!());
  prewarm(s.a, task, () => machine.warm!()); // asking twice makes one
  expect(screensFor(s.a), 'a browser made ready has no screen yet').toEqual([]);
  const r = await runPortal(s.a, { machine, st: s.st, decide: done }, { portal: 'Alpha site', goal: 'Read it', requestedBy: 'agent:research', taskId: task, threadId: randomUUID() }); // asked while it is still warming: waits for it
  expect(r.status).toBe('done'); expect(log).toEqual(['warm', 'navigate#1:https://alpha.example.test/login']);
  const [screen] = screensFor(s.a); expect(screen).toMatchObject({ title: 'Alpha site' }); expect(screen.runId, 'the first job\'s id is the screen\'s').toBe(r.runId);
  const [run] = await s.a.dal.find<{ sandbox_seconds: number }>('portal_runs', { id: r.runId }); expect(Number(run.sandbox_seconds), 'the time since it was made ready is counted').toBe(7);
  await releaseHeld(s.a, task);
  // unused
  const lonely = randomUUID(); prewarm(s.a, lonely, () => machine.warm!());
  await new Promise((ok) => setTimeout(ok, 120));
  await releaseHeld(s.a, lonely);
  expect(log.at(-1)).toBe('stop#2');
  const rows = await s.a.dal.find<{ goal: string; sandbox_seconds: number; status: string }>('portal_runs');
  expect(rows.some((x) => x.goal === 'A browser was made ready but not needed' && Number(x.sandbox_seconds) === 7 && x.status === 'stopped')).toBe(true); // its minutes are not hidden
});
