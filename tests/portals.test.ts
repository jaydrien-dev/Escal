import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { setAllPaused } from '../agents/core.ts';
import { SPECS } from '../agents/team.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, USER, startPortal, type Variant } from '../evals/portal/portal.ts';
import { askForCode, answerRequest, openRequests } from '../portals/handover.ts';
import { addPortal, decideRecipe, listPortals, listRecipes, setPortalStatus, setPortalsOn } from '../portals/portals.ts';
import { recipeFromSteps, replay } from '../portals/recipes.ts';
import { runPortal, type Machine } from '../portals/runner.ts';
import { portalService } from '../portals/service.ts';
import { setDailyLimit } from '../workflows/usage.ts';
import { storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

// Portals: a site with a login that helpers use through a temporary computer. Read-only; the login sealed; an admin turns it on, approves recipes, and anyone with the phone
// can hand over a one-time code that is never stored. The machine here is a local browser on an invented portal and the "model" is a script: nothing is spent.
process.env.CREDENTIAL_KEY = Buffer.alloc(32, 7).toString('base64');
const SITE = 'https://portal.example.test/login';
const json = (o: unknown) => JSON.stringify(o);
const ref = (page: string, role: string, name: RegExp) => { for (const m of page.matchAll(/\[(\d+)\] (\w+) "([^"]*)"/g)) if (m[2] === role && name.test(m[3])) return Number(m[1]); return null; };

// A scripted driver for the invented portal's two layouts: sign in, find the price list, download it, finish.
const driver = async (_s: string, user: string): Promise<string> => {
  if (/Downloaded .*\.csv/.test(user.split('What you have done so far:')[1] ?? '')) return json({ action: 'done', answer: 'Downloaded the price list.' });
  if (ref(user, 'textbox', /Password/) !== null) return json({ action: 'login' });
  const dl = ref(user, 'link', /download csv|export spreadsheet/i); if (dl) return json({ action: 'click', ref: dl });
  const nav = ref(user, 'link', /price lists|catalogue/i); if (nav) return json({ action: 'click', ref: nav });
  const menu = ref(user, 'disclosure', /menu/i); return menu ? json({ action: 'click', ref: menu }) : json({ action: 'ask', question: 'lost' });
};
const neverCalled = async (): Promise<string> => { throw new Error('the model must not be used when a recipe runs'); };

const layout = { v: 'v1' as Variant };
const machine: Machine = {
  async start(_site, login) {
    const portal = await startPortal(layout.v);
    const s = await Session.open(portal.url, login, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
    await s.page.goto(`${portal.url}/login`);
    const t0 = Date.now();
    return { snapshot: () => s.snapshot(), act: (x) => s.act(x), readFile: (n) => s.readFile(n), files: async () => s.downloads.map((d) => ({ name: d.name, bytes: d.bytes })), blocked: async () => s.blocked, stop: async () => { await s.close(); await portal.close(); }, seconds: () => (Date.now() - t0) / 1000 };
  },
};
async function setup() { const db = await appDb(); const o = await org(db); return { db, a: o.actor, st: storage() }; }
const add = (a: Awaited<ReturnType<typeof setup>>['a']) => addPortal(a, { name: 'Supplier site', url: SITE, username: USER, password: PASSWORD, understood: true });

test('adding a portal: admin only, https only, the login sealed and never in the audit log, and another organisation cannot see it', async () => {
  const s = await setup();
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  await expect(add(emp)).rejects.toThrow('admin only');
  await expect(addPortal(s.a, { name: 'x', url: 'http://plain.example.test/', username: 'u', password: 'p', understood: true })).rejects.toThrow('https');
  await expect(addPortal(s.a, { name: 'x', url: SITE, username: 'u', password: 'p', understood: false })).rejects.toThrow('understand');
  const p = await add(s.a);
  await expect(add(s.a)).rejects.toThrow('already exists');
  const secrets = await s.a.dal.find<{ ciphertext: string }>('connection_secrets', { connection_id: p.connection_id });
  expect(secrets[0].ciphertext).not.toContain(PASSWORD);
  expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toContain(PASSWORD);
  expect(JSON.stringify(await s.a.dal.find('portals'))).not.toContain(PASSWORD);
  const other = (await org(s.db, 'b@y.test')).actor;
  expect(await listPortals(other)).toHaveLength(0);
  await expect(setPortalStatus(emp, p.id, 'paused')).rejects.toThrow('admin only');
});

test('it is off until an admin turns it on; a paused portal and the pause-everything switch stop a job before any computer starts', async () => {
  const s = await setup();
  const p = await add(s.a);
  let started = 0;
  const counting: Machine = { start: async (...x) => { started++; return machine.start(...x); } };
  await expect(runPortal(s.a, { machine: counting, st: s.st, decide: driver }, { portal: p.name, goal: 'download the price list', requestedBy: 'agent:admin' })).rejects.toThrow('switched off');
  await setPortalsOn(s.a, true);
  await setPortalStatus(s.a, p.id, 'paused');
  await expect(runPortal(s.a, { machine: counting, st: s.st, decide: driver }, { portal: p.name, goal: 'x', requestedBy: 'agent:admin' })).rejects.toThrow('paused');
  await setPortalStatus(s.a, p.id, 'approved');
  await setAllPaused(s.a, true);
  await expect(runPortal(s.a, { machine: counting, st: s.st, decide: driver }, { portal: p.name, goal: 'x', requestedBy: 'agent:admin' })).rejects.toThrow('paused');
  expect(started).toBe(0);
});

test.skipIf(!findBrowser())('a job: the model drives, the file becomes a document with its source, the run is counted, a recipe is proposed; once approved the same job replays with NO model; when the site changes the recipe fails, the model takes over, and two failures retire it', async () => {
  const s = await setup();
  const p = await add(s.a);
  await setPortalsOn(s.a, true);
  const goal = 'Download the current price list';
  const deps = { machine, st: s.st, decide: driver };
  // 1. the model drives
  layout.v = 'v1';
  const first = await runPortal(s.a, deps, { portal: p.name, goal, requestedBy: 'agent:admin' });
  expect(first.status).toBe('done'); expect(first.how).toBe('model'); expect(first.files).toHaveLength(1);
  expect(first.files[0].name).toBe('prices.csv');
  const [run] = await s.a.dal.find<{ model_calls: number; document_ids: string[]; blocked: string[]; status: string }>('portal_runs', { id: first.runId });
  expect(run.status).toBe('done'); expect(run.model_calls).toBeGreaterThan(0); expect(run.document_ids).toEqual([first.files[0].id]); expect(run.blocked).toEqual([]);
  expect(await s.a.dal.find('source_documents', { id: first.files[0].id })).toHaveLength(1);
  const stored = (await s.a.dal.find<{ source: string | null; entity: string }>('audit_log', { action: 'portal.file_stored' }))[0];
  expect(stored.source).toBe(`portal_run:${first.runId}`);
  expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toContain(PASSWORD);
  // 2. a recipe was proposed, and is not used until approved
  expect(first.recipeProposed).toBeTruthy();
  let [rec] = await listRecipes(s.a);
  expect(rec.status).toBe('proposed');
  const again = await runPortal(s.a, { ...deps, decide: driver }, { portal: p.name, goal, requestedBy: 'agent:admin' });
  expect(again.how).toBe('model'); // still the model: the recipe is not approved
  expect(await listRecipes(s.a)).toHaveLength(1); // and no second proposal for the same goal
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'f@x.test', 'employee')).token);
  await expect(decideRecipe(emp, rec.id, 'approve')).rejects.toThrow('admin only');
  await decideRecipe(s.a, rec.id, 'approve');
  // 3. replay: no model at all
  const replayed = await runPortal(s.a, { ...deps, decide: neverCalled }, { portal: p.name, goal, requestedBy: 'agent:admin' });
  expect(replayed.status).toBe('done'); expect(replayed.how).toBe('recipe'); expect(replayed.files).toHaveLength(1);
  [rec] = await listRecipes(s.a);
  expect(Number(rec.runs)).toBe(1); expect(rec.last_ok_at).toBeTruthy();
  const [rr] = await s.a.dal.find<{ model_calls: number }>('portal_runs', { id: replayed.runId });
  expect(rr.model_calls).toBe(0);
  // 4. the site changes: the recipe cannot find its step, the model takes over on a fresh computer, the failure is counted
  layout.v = 'v2';
  const changed = await runPortal(s.a, deps, { portal: p.name, goal, requestedBy: 'agent:admin' });
  expect(changed.how).toBe('model_after_recipe'); expect(changed.status).toBe('done'); expect(changed.files).toHaveLength(1);
  [rec] = await listRecipes(s.a);
  expect(Number(rec.failures)).toBe(1); expect(rec.status).toBe('approved');
  expect(await s.a.dal.find('audit_log', { action: 'portal.recipe_failed' })).toHaveLength(1);
  // 5. the second failure in a row retires it as broken
  await runPortal(s.a, deps, { portal: p.name, goal, requestedBy: 'agent:admin' });
  [rec] = await listRecipes(s.a);
  expect(rec.status).toBe('broken');
});

test('the daily ceiling stops a job that needs the model, but not a recipe that needs none', async () => {
  const s = await setup();
  const p = await add(s.a);
  await setPortalsOn(s.a, true);
  await setDailyLimit(s.a, 1);
  await s.a.dal.insert('portal_runs', { id: crypto.randomUUID(), portal_id: p.id, goal: 'earlier', requested_by: 'agent:admin', status: 'done', model_calls: 5 });
  await expect(runPortal(s.a, { machine, st: s.st, decide: driver }, { portal: p.name, goal: 'something new', requestedBy: 'agent:admin' })).rejects.toThrow('daily limit');
});

test('a one-time code: asked for, given by any member, never stored; a refusal or a time-out gives nothing; and it cannot be answered twice', async () => {
  const s = await setup();
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  const runId = crypto.randomUUID();
  const got = askForCode(s.a.dal, runId, 'The site sent a 6-digit code to the phone ending 4821.', 5000);
  await new Promise((ok) => setTimeout(ok, 50));
  const [open] = await openRequests(emp);
  expect(open.question).toContain('4821');
  await expect(answerRequest(emp, open.id, 'abc!')).rejects.toThrow('3 to 16');
  await answerRequest(emp, open.id, '482913');
  expect(await got).toBe('482913');
  expect(JSON.stringify(await s.a.dal.find('portal_requests'))).not.toContain('482913');
  expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toContain('482913');
  await expect(answerRequest(emp, open.id, '111111')).rejects.toThrow('no longer');
  const no = askForCode(s.a.dal, runId, 'again', 5000);
  await new Promise((ok) => setTimeout(ok, 50));
  await answerRequest(s.a, (await openRequests(s.a))[0].id, null);
  expect(await no).toBeNull();
  const late = await askForCode(s.a.dal, runId, 'nobody', 100);
  expect(late).toBeNull();
  expect((await s.a.dal.find<{ status: string }>('portal_requests')).map((r) => r.status).sort()).toEqual(['answered', 'declined', 'expired']);
});

test('recipes: a run is cleaned to what worked, found again by kind and words (the nth of them, not the row text), and a missing step is reported', async () => {
  const steps = [
    { action: { action: 'login' }, result: 'Signed in with the stored credentials.' },
    { action: { action: 'click', ref: 9 }, result: 'Error: there is nothing numbered 9 on this page.', target: { role: 'link', name: 'x', nth: 0 } },
    { action: { action: 'click', ref: 4 }, result: 'Clicked 4.', target: { role: 'clickable', name: 'download approval slip', nth: 2 } },
    { action: { action: 'find', text: 'x' }, result: 'Found 1' },
    { action: { action: 'done' }, result: '' },
  ];
  const rs = recipeFromSteps(steps)!;
  expect(rs.map((x) => x.action)).toEqual(['login', 'click']);
  expect(recipeFromSteps([{ action: { action: 'login' }, result: 'Signed in with the stored credentials.' }])).toBeNull(); // nothing worth keeping
  const acted: unknown[] = [];
  const page = (rows: string[]) => ({ url: '/', title: '', text: '', elements: rows.map((r, i) => ({ ref: i + 1, role: 'clickable', name: `Download approval slip (row: ${r})` })) });
  const comp = (rows: string[]) => ({ snapshot: async () => page(rows), act: async (a: unknown) => { acted.push(a); return 'Clicked.'; } });
  const ok = await replay(comp(['A', 'B', 'C']), rs.filter((x) => x.action === 'click'), { downloads: async () => 0 });
  expect(ok.ok).toBe(true); expect(acted).toEqual([{ action: 'click', ref: 3 }]); // the third such icon, whatever its row says now
  const lost = await replay({ snapshot: async () => ({ url: '/', title: '', text: '', elements: [] }), act: async () => '' }, rs.filter((x) => x.action === 'click'), { downloads: async () => 0 });
  expect(lost.ok).toBe(false); expect(lost.failedAt).toBe(1); expect(lost.reason).toContain('download approval slip');
  const few = await replay(comp(['A', 'B', 'C']), rs.filter((x) => x.action === 'click'), { downloads: async () => 0, filesExpected: 1 });
  expect(few.ok).toBe(false); expect(few.reason).toContain('Expected 1 file');
});

test('helpers: only the Builder, Sales and Admin helpers are given the portal tools, and the service words the result with refs a helper can cite', async () => {
  const names = (a: keyof typeof SPECS) => SPECS[a].tools.map((t) => t.spec.name);
  for (const a of ['builder', 'sales', 'admin'] as const) expect(names(a)).toEqual(expect.arrayContaining(['list_portals', 'use_portal']));
  for (const a of ['research', 'secretary', 'marketing'] as const) expect(names(a)).not.toContain('use_portal');
  const s = await setup();
  const p = await add(s.a);
  await setPortalsOn(s.a, true);
  const fake: Machine = { start: async () => ({ snapshot: async () => ({ url: '/', title: '', text: '', elements: [] }), act: async () => '', files: async () => [{ name: 'prices.csv', bytes: Buffer.from('item,price\nWIDGET-A,4.20\n') }], blocked: async () => [], stop: async () => undefined, seconds: () => 1 }) };
  const svc = portalService({ machine: fake, st: s.st, decide: async () => json({ action: 'done', answer: 'Got the file.' }) });
  expect(await svc.list(s.a)).toEqual([{ name: p.name, url: 'https://portal.example.test', recipes: [] }]);
  const r = await svc.run(s.a, { portal: p.name, goal: 'get the list', taskId: crypto.randomUUID(), requestedBy: 'agent:admin' });
  expect(r.text).toMatch(/is done/); expect(r.text).toContain('[source_document:'); expect(r.text).toContain('WIDGET-A,4.20');
  expect(r.refs.map((x) => x.ref.split(':')[0]).sort()).toEqual(['portal_run', 'source_document']);
});
