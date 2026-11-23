import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { setAllPaused } from '../agents/core.ts';
import { SPECS } from '../agents/team.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, USER, startPortal, type Variant } from '../evals/portal/portal.ts';
import { answerForm, askForm, declineForm, openForms } from '../chat/forms.ts';
import { formCards } from '../web/formcard.ts';
import { addPortal, decideRecipe, ensureSitePortal, listPortals, listRecipes, setPortalStatus, setPortalsOn } from '../portals/portals.ts';
import { formatDate, paramize, parseDateWord, rangeOf, recipeFromSteps, replay, resolveParams } from '../portals/recipes.ts';
import { runPortal, type Machine } from '../portals/runner.ts';
import { portalService } from '../portals/service.ts';
import { setDailyLimit } from '../config/usage.ts';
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

test('adding a portal: any member, https only, the login sealed and never in the audit log, and another organisation cannot see it', async () => {
  const s = await setup();
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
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
  await setPortalStatus(emp, p.id, 'paused'); await setPortalStatus(emp, p.id, 'approved'); // anyone can pause or resume
  await expect(setPortalStatus(emp, p.id, 'retired')).rejects.toThrow('admin only'); // retiring is an admin's
});

test('it is off until an admin turns it on; a paused portal and the pause-everything switch stop a job before any computer starts', async () => {
  const s = await setup();
  const p = await add(s.a);
  let started = 0;
  const counting: Machine = { start: async (...x) => { started++; return machine.start(...x); } };
  await setPortalsOn(s.a, false); // on by default while testing; an admin can switch it off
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
  await decideRecipe(emp, rec.id, 'approve'); // any member may approve a recipe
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
}, { timeout: 240_000, retry: 2 }); // several real browsers: slow under a loaded machine, not flaky alone

test('the daily ceiling stops a job that needs the model, but not a recipe that needs none', async () => {
  const s = await setup();
  const p = await add(s.a);
  await setPortalsOn(s.a, true);
  await setDailyLimit(s.a, 1);
  await s.a.dal.insert('portal_runs', { id: crypto.randomUUID(), portal_id: p.id, goal: 'earlier', requested_by: 'agent:admin', status: 'done', model_calls: 5 });
  await expect(runPortal(s.a, { machine, st: s.st, decide: driver }, { portal: p.name, goal: 'something new', requestedBy: 'agent:admin' })).rejects.toThrow('daily limit');
});

test('forms are asked in a chat only: a job with no chat cannot ask; any member answers; what is typed is never stored; checks are made field by field; decline and time-out give nothing', async () => {
  const s = await setup();
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  const thread = crypto.randomUUID(), spec = { title: 'Sign in', intro: 'Type the details.', remember: 'Remember', fields: [{ key: 'u', label: 'Email', type: 'text' as const, value: 'prefill@x.test' }, { key: 'p', label: 'Password', type: 'password' as const, value: 'LEAKED-SECRET' }, { key: 'c', label: 'Colour', type: 'choice' as const, options: ['red', 'blue'] }, { key: 'd', label: 'Day', type: 'date' as const }] };
  expect(await askForm(s.a.dal, { spec, threadId: null })).toBeNull(); // no chat to ask in
  const got = askForm(s.a.dal, { spec, threadId: thread, runId: crypto.randomUUID(), waitMs: 5000 });
  await new Promise((ok) => setTimeout(ok, 50));
  expect(await openForms(emp, crypto.randomUUID())).toHaveLength(0); // another chat does not see it
  const [open] = await openForms(emp, thread);
  expect(JSON.stringify(open.spec)).not.toContain('LEAKED-SECRET'); // a secret field is never prefilled, or stored
  expect(open.spec.fields[0].value).toBe('prefill@x.test');
  await expect(answerForm(emp, open.id, { u: 'a@b.test', p: '', c: 'red', d: '2026-11-01' }, false)).rejects.toThrow('Password: please fill');
  await expect(answerForm(emp, open.id, { u: 'a@b.test', p: 'x', c: 'green', d: '2026-11-01' }, false)).rejects.toThrow('choose one of');
  await expect(answerForm(emp, open.id, { u: 'a@b.test', p: 'x', c: 'red', d: 'soon' }, false)).rejects.toThrow('choose a date');
  await answerForm(emp, open.id, { u: 'a@b.test', p: 'hunter2-secret', c: 'red', d: '2026-11-01' }, true);
  expect(await got).toMatchObject({ values: { u: 'a@b.test', p: 'hunter2-secret', c: 'red', d: '2026-11-01' }, remember: true, id: open.id });
  expect(JSON.stringify(await s.a.dal.find('form_requests'))).not.toContain('hunter2-secret');
  expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toMatch(/hunter2|a@b\.test/); // who and which fields, never what
  await expect(answerForm(emp, open.id, {}, false)).rejects.toThrow('no longer');
  const no = askForm(s.a.dal, { spec, threadId: thread, waitMs: 5000 });
  await new Promise((ok) => setTimeout(ok, 50));
  await declineForm(s.a, (await openForms(s.a, thread))[0].id);
  expect(await no).toBeNull();
  expect(await askForm(s.a.dal, { spec, threadId: thread, waitMs: 100 })).toBeNull();
  expect((await s.a.dal.find<{ status: string }>('form_requests')).map((r) => r.status).sort()).toEqual(['answered', 'declined', 'expired']);
});

test('the form card: a scrollable body, "remember" on the left and "Done" on the right, chips for a few choices, a date picker, a password box that is never filled; no card without a form', async () => {
  const html = formCards({ lang: 'en', path: '/chat' } as never, [{ id: crypto.randomUUID(), run_id: null, thread_id: crypto.randomUUID(), title: 'Sign in to x.test', status: 'open', created_at: '', spec: { title: 'Sign in to x.test', intro: 'Type it.', remember: 'Remember these details', fields: [{ key: 'u', label: 'Email', type: 'text' }, { key: 'p', label: 'Password', type: 'password' }, { key: 'k', label: 'Branch', type: 'choice', options: ['KL', 'Penang'] }, { key: 'd', label: 'From', type: 'date' }] } }]);
  expect(html).toMatch(/formcard-body/); expect(html).toMatch(/formcard-foot/);
  expect(html.indexOf('class="remember"')).toBeLessThan(html.indexOf('class="primary"')); // left of Done
  expect(html).toContain('type="password"'); expect(html).toContain('type="radio"'); expect(html).toContain('type="date"');
  expect(html).toMatch(/\/chat\/t\/[0-9a-f-]{36}\/form\/[0-9a-f-]{36}\/done/);
  expect(formCards({ lang: 'en', path: '/' } as never, [])).toBe('');
});

test.skipIf(!findBrowser())('a site named in a chat: no login stored, so the agent asks for the sign-in in a form (the platform reads the boxes), types it itself, the model never sees it, and "remember" keeps it sealed for next time', async () => {
  const s = await setup();
  await setPortalsOn(s.a, true);
  const thread = crypto.randomUUID();
  layout.v = 'v1';
  const portal = await ensureSitePortal(s.a, 'https://shop.example.test/login');
  expect(portal.name).toBe('shop.example.test'); expect(portal.username).toBe('');
  expect((await ensureSitePortal(s.a, 'https://shop.example.test/other')).id).toBe(portal.id); // the same site is the same portal
  const prompts: string[] = [];
  const decide = async (_sys: string, user: string): Promise<string> => {
    prompts.push(user);
    const done = user.split('What you have done so far:')[1] ?? '';
    if (/Downloaded .*\.csv/.test(done)) return json({ action: 'done', answer: 'Downloaded the price list.' });
    if (ref(user, 'textbox', /Password/) !== null) {
      if (!/filled in the sign-in boxes/.test(done)) return json({ action: 'need_login' });
      return json({ action: 'click', ref: ref(user, 'button', /Sign in/) });
    }
    return driver(_sys, user);
  };
  // the person at the chat: answers the form when it appears
  const person = (async () => {
    for (let i = 0; i < 100; i++) {
      const [f] = await openForms(s.a, thread);
      if (f) {
        expect(f.spec.title).toContain('shop.example.test');
        expect(f.spec.fields.map((x) => x.label)).toEqual(['Username', 'Password']);
        expect(f.spec.fields[1].type).toBe('password'); expect(f.spec.remember).toBeTruthy();
        const [u, p] = f.spec.fields.map((x) => x.key);
        await answerForm(s.a, f.id, { [u]: USER, [p]: PASSWORD }, true);
        return true;
      }
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return false;
  })();
  const out = await runPortal(s.a, { machine, st: s.st, decide }, { portal: portal.id, goal: 'Download the current price list', requestedBy: 'agent:admin', threadId: thread });
  expect(await person).toBe(true);
  expect(out.status).toBe('done');
  expect(prompts.some((p) => p.includes(PASSWORD))).toBe(false);
  expect(prompts.some((p) => p.includes('no login is stored'))).toBe(true);
  expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toContain(PASSWORD);
  expect(JSON.stringify(await s.a.dal.find('form_requests'))).not.toContain(PASSWORD);
  const saved = (await listPortals(s.a))[0];
  expect(saved.username).toBe(USER);
  expect(await s.a.dal.find('audit_log', { action: 'portal.login_saved' })).toHaveLength(1);
  // next time: the stored login is used, nobody is asked
  const second = await runPortal(s.a, { machine, st: s.st, decide: driver }, { portal: portal.id, goal: 'Download the current price list', requestedBy: 'agent:admin', threadId: thread });
  expect(second.status).toBe('done'); expect(await openForms(s.a, thread)).toHaveLength(0);
});

test('recipe parameters: dates typed in a run become placeholders; a later run gives them in words or dates, in the format the site wants, and the rest is asked', () => {
  const now = new Date(Date.UTC(2026, 10, 13)); // Friday 13 Nov 2026
  expect(rangeOf('last week', now)!.map((d) => formatDate(d, 'iso'))).toEqual(['2026-11-02', '2026-11-08']);
  expect(rangeOf('this month', now)!.map((d) => formatDate(d, 'iso'))).toEqual(['2026-11-01', '2026-11-30']);
  expect(rangeOf('last month', now)!.map((d) => formatDate(d, 'iso'))).toEqual(['2026-10-01', '2026-10-31']);
  expect(rangeOf('last 7 days', now)!.map((d) => formatDate(d, 'iso'))).toEqual(['2026-11-07', '2026-11-13']);
  expect(rangeOf('someday', now)).toBeNull();
  expect(formatDate(parseDateWord('yesterday', now)!, 'dmy')).toBe('12/11/2026');
  expect(parseDateWord('31/02/2026', now)).toBeNull(); expect(parseDateWord('2026-11-01', now)!.toISOString().slice(0, 10)).toBe('2026-11-01');
  const steps = [{ action: 'type', text: '01/11/2026', target: { role: 'textbox', name: 'from date', nth: 0 } }, { action: 'type', text: '07/11/2026', target: { role: 'textbox', name: 'to date', nth: 0 } }, { action: 'type', text: 'ACME', target: { role: 'textbox', name: 'name', nth: 0 } }];
  const { steps: ps, params } = paramize(steps);
  expect(ps.map((x) => x.text)).toEqual(['{date1}', '{date2}', 'ACME']); // only dates move
  expect(params.map((p) => [p.name, p.format, p.label])).toEqual([['date1', 'dmy', 'From date'], ['date2', 'dmy', 'To date']]);
  expect(resolveParams(params, { range: 'last week' }, now)).toEqual({ values: { date1: '02/11/2026', date2: '08/11/2026' }, missing: [] });
  expect(resolveParams(params, { date1: '2026-11-03' }, now).missing.map((p) => p.name)).toEqual(['date2']); // the other is asked in the chat
  expect(resolveParams(params, undefined, now).missing).toHaveLength(2);
});

test('recipes: a run is cleaned to what worked, found again by kind and words (the nth of them, not the row text), and a missing step is reported', async () => {
  const steps = [
    { action: { action: 'login' }, result: 'Signed in with the stored credentials.' },
    { action: { action: 'click', ref: 9 }, result: 'Error: there is nothing numbered 9 on this page.', target: { role: 'link', name: 'x', nth: 0 } },
    { action: { action: 'click', ref: 4 }, result: 'Clicked 4.', target: { role: 'clickable', name: 'download file', nth: 2 } },
    { action: { action: 'find', text: 'x' }, result: 'Found 1' },
    { action: { action: 'done' }, result: '' },
  ];
  const rs = recipeFromSteps(steps)!;
  expect(rs.map((x) => x.action)).toEqual(['login', 'click']);
  expect(recipeFromSteps([{ action: { action: 'login' }, result: 'Signed in with the stored credentials.' }])).toBeNull(); // nothing worth keeping
  expect(recipeFromSteps([{ action: { action: 'click', ref: 1 }, result: 'Clicked 1.', target: { role: 'link', name: 'travel', nth: 0 } }])).toHaveLength(1); // one click is a recipe too
  const acted: unknown[] = [];
  const page = (rows: string[]) => ({ url: '/', title: '', text: '', elements: rows.map((r, i) => ({ ref: i + 1, role: 'clickable', name: `Download file (row: ${r})` })) });
  const comp = (rows: string[]) => ({ snapshot: async () => page(rows), act: async (a: unknown) => { acted.push(a); return 'Clicked.'; } });
  const ok = await replay(comp(['A', 'B', 'C']), rs.filter((x) => x.action === 'click'), { downloads: async () => 0 });
  expect(ok.ok).toBe(true); expect(ok.finalPage?.url).toBe('/'); expect(acted).toEqual([{ action: 'click', ref: 3 }]); // the third such icon, whatever its row says now
  const lost = await replay({ snapshot: async () => ({ url: '/', title: '', text: '', elements: [] }), act: async () => '' }, rs.filter((x) => x.action === 'click'), { downloads: async () => 0 });
  expect(lost.ok).toBe(false); expect(lost.failedAt).toBe(1); expect(lost.reason).toContain('download file');
  const few = await replay(comp(['A', 'B', 'C']), rs.filter((x) => x.action === 'click'), { downloads: async () => 0, filesExpected: 1 });
  expect(few.ok).toBe(false); expect(few.reason).toContain('Expected 1 file');
});

test('helpers: every role is given the portal tools, and the service words the result with refs a helper can cite', async () => {
  const names = (a: keyof typeof SPECS) => SPECS[a].tools.map((t) => t.spec.name);
  for (const a of ['sales', 'admin'] as const) expect(names(a)).toEqual(expect.arrayContaining(['list_portals', 'use_portal']));
  for (const a of ['research', 'secretary', 'marketing'] as const) expect(names(a)).toContain('use_portal'); // one agent in six roles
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

test.skipIf(!findBrowser())('a site job has a wall-clock limit: past it the platform stops the job and says so (found live: a job ran 20+ minutes)', async () => {
  const s = await setup();
  const p = await add(s.a);
  await setPortalsOn(s.a, true);
  process.env.PORTAL_JOB_MAX_MINUTES = '0.001'; // 60 ms
  try {
    layout.v = 'v1';
    const slow = async (sys: string, user: string): Promise<string> => { await new Promise((ok) => setTimeout(ok, 120)); return driver(sys, user.replace('Downloaded', 'Nothing')); };
    const r = await runPortal(s.a, { machine, st: s.st, decide: slow }, { portal: p.name, goal: 'Download the current price list', requestedBy: 'agent:admin' });
    expect(r.status).not.toBe('done');
    expect(r.answer).toMatch(/platform stopped it/);
  } finally { delete process.env.PORTAL_JOB_MAX_MINUTES; }
}, 60000);
