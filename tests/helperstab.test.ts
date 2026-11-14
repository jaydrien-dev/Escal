import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { setAgentPaused } from '../agents/core.ts';
import type { ModelTurn } from '../agents/llm.ts';
import { addJob, beat, dropJob, helpersView, setPriority, setWorkers } from '../agents/overview.ts';
import { runQueued, type TeamDeps } from '../agents/team.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplined, org, PW } from './helpers.ts';

// The Helpers tab: numbered workers (Research 1, 2, 3), a list per helper with priority, and background work that goes on with nobody logged in. The model is a script; what is
// tested is what the platform itself does: who takes what, in which order, how many at once, who may change what, and what the page says.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });
const report = (summary: string): ModelTurn => disciplined({ content: '', toolCalls: [{ id: `c-${Math.random().toString(36).slice(2, 7)}`, name: 'report', args: { summary } }] }, []);
// A model that waits at the door until it is let go, so a test can look at the page while the helpers are in the middle of their jobs.
function gated() {
  let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
  const started: string[] = [];
  const deps = (): TeamDeps => ({ st: storage(), jev, brain: async (req) => { started.push(String(req.messages[0]?.content ?? '').split('\n')[0]); await gate; return report('Done.'); } });
  return { deps, open, started };
}
async function setup() {
  const db = await appDb(); const o = await org(db); const admin = o.actor;
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, o, admin, employee: await authenticate(db, e.token) };
}
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test('a helper with two workers does two jobs side by side, takes them most urgent first, and the third waits for a free worker', async () => {
  const s = await setup();
  const later = await addJob(s.admin, 'research', 'Whenever: compare the two suppliers', 'later');
  const normal = await addJob(s.admin, 'research', 'Normal: look into delivery times');
  const urgent = await addJob(s.admin, 'research', 'Urgent: check the new price list', 'first');
  const g = gated();
  const run = runQueued(s.admin.dal, g.deps());
  await tick();
  const v = await helpersView(s.admin);
  const r = v.helpers.find((h) => h.agent === 'research')!;
  expect(r.workerCount).toBe(2);
  expect(r.state).toBe('working');
  expect(r.workers.map((w) => [w.n, w.job?.goal])).toEqual([[1, 'Urgent: check the new price list'], [2, 'Normal: look into delivery times']]); // priority decides who goes first
  expect(r.waiting.map((j) => j.goal)).toEqual(['Whenever: compare the two suppliers']);
  expect(v.working).toBe(2);
  expect(v.waiting).toBe(1);
  g.open();
  expect(await run).toBe(2);
  expect(await runQueued(s.admin.dal, { ...g.deps(), brain: async () => report('Done.') })).toBe(1); // the next pass takes the one that waited, on the first free worker
  const rows = await s.admin.dal.find<{ id: string; status: string; worker: number | null }>('agent_tasks');
  expect(rows.map((x) => x.status)).toEqual(['done', 'done', 'done']);
  expect(rows.find((x) => x.id === later)!.worker).toBe(1);
  expect(rows.find((x) => x.id === urgent)!.worker).toBe(1);
  expect(rows.find((x) => x.id === normal)!.worker).toBe(2);
});

test('an admin sets how many workers a helper has, between 1 and 5; one worker means one job at a time; an employee cannot; it is audited', async () => {
  const s = await setup();
  await expect(setWorkers(s.employee, 'research', 3)).rejects.toThrow(/admin/i);
  await expect(setWorkers(s.admin, 'research', 6)).rejects.toThrow(/between 1 and 5/);
  await expect(setWorkers(s.admin, 'nobody', 2)).rejects.toThrow(/Choose one of the helpers/);
  await setWorkers(s.admin, 'research', 1);
  for (const goal of ['One', 'Two']) await addJob(s.admin, 'research', goal);
  const g = gated();
  const run = runQueued(s.admin.dal, g.deps());
  await tick();
  expect(g.started).toHaveLength(1);
  g.open();
  expect(await run).toBe(1);
  await setWorkers(s.admin, 'research', 5);
  expect((await helpersView(s.admin)).helpers.find((h) => h.agent === 'research')!.workers).toHaveLength(5);
  expect(await s.admin.dal.find('audit_log', { action: 'agent.workers_set' })).toHaveLength(2);
});

test('priority can be changed while a job waits, by who asked or an admin, and a job that has started cannot be moved; removing a waiting job leaves a record', async () => {
  const s = await setup();
  const mine = await addJob(s.employee, 'sales', 'Draft a note to the new supplier');
  const theirs = await addJob(s.admin, 'sales', 'Admin-only job');
  await setPriority(s.employee, mine, 'first');
  expect((await helpersView(s.employee)).helpers.find((h) => h.agent === 'sales')!.waiting[0]).toMatchObject({ id: mine, priority: 1, mine: true });
  await expect(setPriority(s.employee, theirs, 'first')).rejects.toThrow(/Only the person who asked/);
  await setPriority(s.admin, mine, 'later'); // an admin may
  await expect(setPriority(s.admin, mine, 'urgent')).rejects.toThrow(/how urgent/);
  await dropJob(s.admin, theirs);
  expect((await s.admin.dal.find<{ status: string; result: { summary: string } }>('agent_tasks', { id: theirs }))[0]).toMatchObject({ status: 'stopped' });
  expect(await s.admin.dal.find('audit_log', { action: 'agent_task.dropped' })).toHaveLength(1);
  await runQueued(s.admin.dal, { st: storage(), jev, brain: async () => report('Done.') });
  await expect(setPriority(s.admin, mine, 'first')).rejects.toThrow(/already started or ended/);
});

test('work goes on with nobody logged in: a job added from the page is picked up by the background pass, and its answer is kept for the page', async () => {
  const s = await setup();
  beat(s.admin.dal.tenantId);
  const id = await addJob(s.employee, 'admin', 'Summarise what we have on file about delivery');
  expect(await runQueued(s.admin.dal, { st: storage(), jev, brain: async () => report('Delivery is by sea, 14 days.') })).toBe(1); // the sweep needs no session
  const v = await helpersView(s.employee);
  const h = v.helpers.find((x) => x.agent === 'admin')!;
  expect(h.recent[0]).toMatchObject({ id, goal: 'Summarise what we have on file about delivery', summary: expect.stringContaining('Delivery is by sea'), worker: 1 });
  expect(v.lastPass).not.toBeNull();
  expect(v.usage).toBeNull(); // spend is for admins
  expect((await helpersView(s.admin)).usage).toMatchObject({ limit: expect.any(Number) });
});

test('a job that did not finish needs a person and says so; a paused helper takes nothing; another business is never shown', async () => {
  const s = await setup();
  await addJob(s.admin, 'secretary', 'Find a time next week');
  await runQueued(s.admin.dal, { st: storage(), jev, brain: async () => { throw new Error('down'); } });
  let v = await helpersView(s.admin);
  const sec = v.helpers.find((h) => h.agent === 'secretary')!;
  expect(sec.state).toBe('needs');
  expect(sec.needsYou[0].goal).toBe('Find a time next week');
  expect(v.needs).toBe(1);
  await setAgentPaused(s.admin, 'research', true);
  await addJob(s.admin, 'research', 'Paused helper job');
  expect(await runQueued(s.admin.dal, { st: storage(), jev, brain: async () => report('Done.') })).toBe(1); // it is claimed, then refused by the helper's own pause: nothing was done
  v = await helpersView(s.admin);
  expect(v.helpers.find((h) => h.agent === 'research')!.state).toBe('paused');
  const other = await org(s.db, 'other@x.test');
  await addJob(other.actor, 'builder', 'Not yours');
  expect(JSON.stringify(await helpersView(s.admin))).not.toContain('Not yours');
  void randomUUID;
});

test('the page: a fourth tab, every helper with its numbered workers and waiting list, simple words; an employee has no admin controls; adding and reordering work from the page', async () => {
  const s = await setup();
  const server = await listen(s.db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const session = () => {
      const jar: Record<string, string> = {};
      return async (path: string, body?: Record<string, string>) => {
        const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
        for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
        return { res, text: await res.text() };
      };
    };
    const admin = session();
    await admin('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    const page = (await admin('/helpers')).text;
    expect(page).toContain('<h1>Helpers</h1>');
    for (const n of ['Builder', 'Sales and service', 'Admin', 'Secretary', 'Marketing', 'Research']) expect(page).toContain(`<strong>${n}</strong>`);
    expect(page).toContain('Research 1');
    expect(page).toContain('Research 2');
    expect(page).toContain('keep working in the background when nobody is here');
    expect(page).toContain('Manage'); // admin controls
    expect(page).toMatch(/<a href="\/helpers" aria-current="page">Helpers/); // the fourth tab
    const added = await admin('/helpers/job', { agent: 'research', goal: 'Look into freight rates', priority: 'later' });
    expect(added.res.headers.get('location')).toBe('/helpers?ok=helpers.added');
    const after = (await admin('/helpers?ok=helpers.added')).text;
    expect(after).toContain('Look into freight rates');
    expect(after).toContain('Waiting in line (1)');
    const [row] = await s.admin.dal.find<{ id: string }>('agent_tasks');
    expect((await admin(`/helpers/job/${row.id}/first`, {})).res.headers.get('location')).toBe('/helpers?ok=helpers.updated');
    expect((await admin('/helpers/research/workers', { n: '3' })).res.status).toBe(303);
    expect((await admin('/helpers')).text).toContain('Research 3');
    expect((await admin('/helpers/research/workers', { n: '9' })).text).toContain('between 1 and 5');
    const emp = session();
    await emp('/login', { email: 'e@x.test', password: PW });
    const empPage = (await emp('/helpers')).text;
    expect(empPage).not.toContain('Manage');
    expect(empPage).not.toContain('Model calls today');
    expect((await emp('/helpers/research/pause', {})).text).toMatch(/admin/i);
  } finally { server.close(); }
});

test('the tab shows a number when a helper has a job that did not finish, and not for a job a person removed or for a helper that is fine', async () => {
  const { helpersNeedCount } = await import('../agents/overview.ts');
  const s = await setup();
  expect(await helpersNeedCount(s.admin.dal)).toBe(0);
  const gone = await addJob(s.admin, 'marketing', 'Not wanted any more');
  await dropJob(s.admin, gone);
  expect(await helpersNeedCount(s.admin.dal)).toBe(0); // removed by a person: not a failure
  await addJob(s.admin, 'secretary', 'Find a time next week');
  await addJob(s.admin, 'secretary', 'Another thing for the Secretary');
  await runQueued(s.admin.dal, { st: storage(), jev, brain: async () => { throw new Error('down'); } });
  expect(await helpersNeedCount(s.admin.dal)).toBe(1); // counted per helper, not per job
  const server = await listen(s.db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    expect((await go('/chat')).text).toMatch(/<a href="\/helpers">Helpers <span class="count"[^>]*>1<\/span>/); // visible from any tab
    const biz = (await go('/business')).text;
    expect(biz).toContain('now in the Helpers tab'); // and the Business page no longer repeats the helpers
    expect(biz).not.toContain('action="/business/agents');
  } finally { server.close(); }
});
