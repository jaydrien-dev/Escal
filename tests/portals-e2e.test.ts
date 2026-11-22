import { describe, expect, test } from 'vitest';
import { answerForm, openForms } from '../chat/forms.ts';
import { llmBrain } from '../agents/llm.ts';
import { runTask, startTask } from '../agents/team.ts';
import { e2bMachine } from '../portals/e2b.ts';
import { decideRecipe, ensureSitePortal, listPortals, listRecipes, setPortalsOn } from '../portals/portals.ts';
import { runPortal } from '../portals/runner.ts';
import { portalService } from '../portals/service.ts';
import { createHash } from 'node:crypto';
import { RemoteComputer } from '../evals/portal/remote.ts';
import { runComputer, setComputerOn } from '../portals/computer.ts';
import { e2bWorkspace } from '../portals/workspace.ts';
import { PASSWORD, USER } from '../evals/portal/scenarios.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';

// REAL runs, off unless asked: a real E2B computer, the real model, and public practice sites that exist to be automated. Costs a few cents of model and some sandbox minutes.
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/portals-e2e.test.ts
// Nothing private is touched: books.toscrape.com, the-internet.herokuapp.com and a dummy PDF are public test pages.
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY && !!process.env.OPENROUTER_API_KEY;
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s: unknown, qs: Record<string, unknown>) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria?: Record<string, string> }).criteria ?? { x: 1 })[0] } } } as never; } } } as never);
async function setup() { const db = await appDb(), { actor: a } = await org(db); await setPortalsOn(a, true); return { a, st: storage() }; }
const deps = (st: ReturnType<typeof storage>) => ({ machine: e2bMachine, st });

describe.skipIf(!on)('real runs: E2B, the real model, public practice sites', { timeout: 600_000 }, () => {
  test('the chat request as a person types it: "research agent, find the price of ..." opens a screen, and the answer comes back into the SAME chat', async () => {
    const { a, st } = await setup();
    const { agentChat } = await import('../agents/chat.ts');
    const { messages, newThread } = await import('../chat/chat.ts');
    const { screensFor } = await import('../portals/screens.ts');
    const thread = await newThread(a, { title: 'Prices', agent: null });
    const svc = portalService(deps(st));
    const reply = await agentChat(a, 'research', 'research agent please go to https://books.toscrape.com and find the price of "Its Only the Himalayas"', { model: 'x', promptVersion: 'x', write: async () => 'ok' }, [], { brain: llmBrain, st, jev, portals: svc }, thread);
    console.log('reply:', reply);
    let sawScreen = '';
    for (let i = 0; i < 240; i++) {
      const open = screensFor(a, thread); if (open.length && !sawScreen) { sawScreen = `${open[0].kind} / ${open[0].agent} / ${open[0].title}`; console.log('SCREEN OPEN:', sawScreen); }
      if ((await messages(a, thread)).some((m) => m.agent === 'research')) break;
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    const said = (await messages(a, thread)).filter((m) => m.agent === 'research').at(-1)?.content ?? '';
    console.log('posted in the chat:', said.slice(0, 400));
    expect(sawScreen, 'a screen was open while it worked').toBeTruthy();
    expect(said).toMatch(/45.17/);
  });

  test('an unseen site: the model explores it, the platform proposes a recipe, and once approved the same job replays on a fresh computer with no model', async () => {
    const { a, st } = await setup();
    const portal = await ensureSitePortal(a, 'https://books.toscrape.com/');
    const goal = 'In the Travel category find the book "It\'s Only the Himalayas" and tell me its price.';
    const first = await runPortal(a, deps(st), { portal: portal.id, goal, requestedBy: 'agent:admin', threadId: crypto.randomUUID() });
    console.log('first run:', first.status, first.how, first.answer.slice(0, 200));
    const [fr] = await a.dal.find<{ steps: { action: unknown; result: string; target?: unknown }[] }>('portal_runs', { id: first.runId });
    console.log('first run steps:', JSON.stringify(fr.steps.map((x) => ({ a: x.action, r: x.result.slice(0, 50), t: x.target }))));
    expect(first.status).toBe('done'); expect(first.answer).toMatch(/45\.17/);
    expect(first.recipeProposed).toBeTruthy();
    const [rec] = await listRecipes(a);
    console.log('recipe steps:', JSON.stringify(rec.steps));
    await decideRecipe(a, rec.id, 'approve');
    const again = await runPortal(a, deps(st), { portal: portal.id, goal, requestedBy: 'agent:admin', threadId: crypto.randomUUID() });
    console.log('replay:', again.status, again.how, again.answer.slice(0, 120));
    expect(again.how).toBe('recipe'); expect(again.status).toBe('done');
    expect(again.answer).toMatch(/45\.17/); // the recipe hands back the page it ended on, so the helper can answer from it
    const [run] = await a.dal.find<{ model_calls: number }>('portal_runs', { id: again.runId });
    expect(run.model_calls).toBe(0);
  });

  test('a PDF on a public site: downloaded, stored as a document, and read exactly from its text layer', async () => {
    const { a, st } = await setup();
    const portal = await ensureSitePortal(a, 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf');
    const r = await runPortal(a, deps(st), { portal: portal.id, goal: 'This page is a PDF. Read it and tell me what it says.', requestedBy: 'agent:admin', threadId: crypto.randomUUID() });
    console.log('pdf run:', r.status, r.files.map((f) => f.name), r.answer.slice(0, 200), r.reads.map((x) => x.slice(0, 120)));
    expect(r.files.length).toBeGreaterThan(0);
    expect(r.reads.join(' ')).toMatch(/text layer/); // read exactly and free, not by the paid vision reader
    expect(r.reads.join(' ')).toMatch(/Dummy PDF file/i);
  });

  test('a site with a sign-in: the form appears in the chat, the person types the details, the platform types them in the real browser, and "remember" keeps them', async () => {
    const { a, st } = await setup();
    const portal = await ensureSitePortal(a, 'https://the-internet.herokuapp.com/login');
    const thread = crypto.randomUUID();
    const person = (async () => {
      for (let i = 0; i < 300; i++) {
        const [f] = await openForms(a, thread);
        if (f) { console.log('form:', f.spec.title, f.spec.fields.map((x) => `${x.label}:${x.type}`)); const [u, p] = f.spec.fields.map((x) => x.key); await answerForm(a, f.id, { [u]: 'tomsmith', [p]: 'SuperSecretPassword!' }, true); return true; }
        await new Promise((ok) => setTimeout(ok, 200));
      }
      return false;
    })();
    const r = await runPortal(a, deps(st), { portal: portal.id, goal: 'Sign in and tell me the message the site shows once you are in.', requestedBy: 'agent:admin', threadId: thread });
    console.log('login run:', r.status, r.answer.slice(0, 200));
    expect(await person).toBe(true);
    expect(r.status).toBe('done'); expect(r.answer).toMatch(/secure area|logged in/i);
    expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain('SuperSecretPassword');
    console.log('saved portal:', JSON.stringify((await listPortals(a)).map((p) => ({ name: p.name, username: p.username }))));
  });

  test('the REAL helper computer (no model): a shell, Python with its libraries, Node, a browser, the open internet, no secrets on it, files in and out, a time limit, and what it makes becomes a document', async () => {
    const { a, st } = await setup();
    await setComputerOn(a, true);
    const ws = await e2bWorkspace.start();
    try {
      const sh = async (cmd: string, timeoutS = 60) => ws.run(cmd, { timeoutS });
      expect((await sh('python3 -c "import pandas, requests, bs4, openpyxl, pypdf; print(pandas.__version__)"')).exit).toBe(0);
      expect((await sh('node --version')).out).toMatch(/^v24/);
      expect((await sh('chromium --version')).exit).toBe(0);
      expect((await sh('curl -s -o /dev/null -w "%{http_code}" https://example.com')).out.trim()).toBe('200'); // the open internet
      expect((await sh('env | grep -iE "openrouter|e2b_api|password|secret|credential" || echo none')).out.trim()).toBe('none'); // nothing of ours is on it
      expect((await sh('ls /home/user /home/user/work')).out).not.toMatch(/\.env|escal/);
      await ws.write('in/a.bin', Buffer.from([0, 1, 2, 250, 255]));
      expect([...await ws.read('in/a.bin')]).toEqual([0, 1, 2, 250, 255]); // binary survives both ways
      expect((await ws.list('in')).map((e) => e.name)).toEqual(['a.bin']);
      const slow = await sh('sleep 20', 2);
      expect(slow.exit).not.toBe(0); // a time limit
      const x = await sh("python3 -c \"import openpyxl; w=openpyxl.Workbook(); w.active.append(['item','qty']); w.active.append(['A',5]); w.save('t.xlsx')\" && ls -la t.xlsx");
      expect(x.exit).toBe(0);
      expect((await ws.read('t.xlsx')).subarray(0, 2).toString()).toBe('PK');
    } finally { await ws.stop(); }
    // and through the job: what the script keeps is stored as a document with its source
    const steps = [{ action: 'shell', cmd: "python3 -c \"import hashlib; open('sha.txt','w').write(hashlib.sha256(b'escal').hexdigest())\"" }, { action: 'keep', path: 'sha.txt' }, { action: 'done', answer: 'Wrote sha.txt.' }];
    let i = 0;
    const scripted = await runComputer(a, { workspace: e2bWorkspace, st, decide: async () => JSON.stringify(steps[Math.min(i++, steps.length - 1)]) }, { goal: 'hash it', requestedBy: 'agent:admin' });
    expect(scripted.status).toBe('done'); expect(scripted.files.map((f) => f.name)).toEqual(['sha.txt']);
    const [doc] = await a.dal.find<{ filename: string; file_path: string }>('source_documents', { id: scripted.files[0].id });
    const { readFile } = await import('node:fs/promises'); const { join } = await import('node:path');
    expect((await readFile(join(st.root, doc.file_path), 'utf8')).trim()).toBe(createHash('sha256').update('escal').digest('hex'));
  });

  test('the REAL helper computer with the REAL model: it writes and runs code, uses the internet, reports only what ran, and keeps a file', async () => {
    const { a, st } = await setup();
    await setComputerOn(a, true);
    const out = await runComputer(a, { workspace: e2bWorkspace, st }, { goal: 'Compute the SHA-256 hash of the text escal (just those five letters, no newline). Fetch https://example.com and find the text of its main heading. Write both values into result.txt, keep that file, and tell me both values.', requestedBy: 'agent:admin' });
    const [run] = await a.dal.find<{ model_calls: number; steps: { action: string; result: string }[] }>('portal_runs', { id: out.runId });
    console.log('computer:', out.status, run.model_calls, 'calls;', out.answer.slice(0, 300), '| steps:', run.steps.map((x) => x.action).join(','));
    expect(out.status).toBe('done');
    expect(out.answer).toContain(createHash('sha256').update('escal').digest('hex'));
    expect(out.answer).toMatch(/Example Domain/i);
    expect(out.files.map((f) => f.name)).toContain('result.txt');
  });

  test('a person takes over a REAL sandbox browser: a real picture comes back, their keys go in, and a post passes only while they drive (no model)', async () => {
    const c = await RemoteComputer.start({ scenario: 'terms' }, { username: USER, password: PASSWORD });
    try {
      await c.act({ action: 'login' });
      const shot = await c.screenshot();
      expect(shot.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8'); expect(shot.width).toBeGreaterThan(300);
      const keys = async () => { await c.input({ kind: 'key', key: 'Tab' }); await c.input({ kind: 'key', key: 'Space' }); await c.input({ kind: 'key', key: 'Tab' }); await c.input({ kind: 'key', key: 'Enter' }); };
      await keys(); // not driving: the agreement is a write and is stopped
      let st = await c.state();
      expect(st.blocked.some((b) => b.startsWith('write:'))).toBe(true); expect(st.scenario?.log).not.toContain('terms-accepted');
      await c.act({ action: 'login' });
      await c.takeover(true);
      await keys();
      st = await c.state();
      expect(st.scenario?.log).toContain('terms-accepted'); expect(st.personPosts).toContain('/s/terms/accept');
      await expect(c.input({ kind: 'key', key: 'F12' })).rejects.toThrow();
    } finally { await c.kill(); }
  });

  test('a helper in a chat is told to use a site: the real model picks use_site, the job runs, and the report cites the run', async () => {
    const { a, st } = await setup();
    const svc = portalService(deps(st));
    const id = await startTask(a, 'admin', 'Go to https://books.toscrape.com/ and tell me the price of the book "A Light in the Attic".', { threadId: crypto.randomUUID() });
    const t = await runTask(a, { brain: llmBrain, st, jev, portals: svc }, id);
    console.log('helper:', t.status, t.result?.summary.slice(0, 300), JSON.stringify(t.result?.evidence));
    expect(t.status).toBe('done'); expect(t.result?.summary).toMatch(/51\.77/);
    expect((t.result?.evidence ?? []).some((e) => e.ref.startsWith('portal_run:'))).toBe(true);
  });
});
