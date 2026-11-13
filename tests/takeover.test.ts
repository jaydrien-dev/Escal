import { expect, test } from 'vitest';
import { answerForm, checkAnswers, openForms } from '../chat/forms.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, SCENARIOS, USER, startScenarioSite } from '../evals/portal/scenarios.ts';
import { ingest } from '../ingestion/ingest.ts';
import { addPortal, setPortalsOn } from '../portals/portals.ts';
import { runPortal, type Machine } from '../portals/runner.ts';
import { viewFor, viewInput, viewShot } from '../portals/takeover.ts';
import { formCards } from '../web/formcard.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, disciplined, org } from './helpers.ts';

// Taking over a helper's browser (founder, 13 Nov 2026), and dropping a file for a helper. No model: the helper is a script, the "person" is the test.
const C = { lang: 'en', path: '/' } as never;
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s: unknown, qs: Record<string, unknown>) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria?: Record<string, string> }).criteria ?? { x: 1 })[0] } } } as never; } } } as never);
const json = (o: unknown) => JSON.stringify(o);
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });
const lastTool = (m: ChatMsg[]) => ([...m].reverse().find((x) => x.role === 'tool') as { content: string } | undefined)?.content ?? '';
function brain(replies: ((m: ChatMsg[]) => ModelTurn)[]): Brain { let n = 0; return async (req) => disciplined(replies[Math.min(n++, replies.length - 1)](req.messages), req.messages); }
const ref = (page: string, role: string, name: RegExp) => { for (const m of page.matchAll(/\[(\d+)\] (\w+) "([^"]*)"/g)) if (m[2] === role && name.test(m[3])) return Number(m[1]); return null; };
async function setup() { const db = await appDb(), { actor: a } = await org(db); return { db, a, st: storage() }; }

test('the drop card: a file field takes a stored document, a helper asks for a file with ask_file and gets a ref it can read and cite', async () => {
  expect(() => checkAnswers({ title: 't', fields: [{ key: 'f', label: 'File', type: 'file' }] }, { f: 'not-an-id' })).toThrow('choose a file');
  expect(checkAnswers({ title: 't', fields: [{ key: 'f', label: 'File', type: 'file' }] }, { f: crypto.randomUUID() }).f).toMatch(/^[0-9a-f-]{36}$/);
  const html = formCards(C, [{ id: crypto.randomUUID(), run_id: null, thread_id: crypto.randomUUID(), title: 'x', status: 'open', created_at: '', spec: { title: 'A file is needed: the statement', remember: null, fields: [{ key: 'file', label: 'the statement', type: 'file' }] } }]);
  expect(html).toContain('type="file"'); expect(html).toContain('enctype="multipart/form-data"'); expect(html).toContain('dropzone');
  const s = await setup(); const thread = crypto.randomUUID();
  const doc = await ingest(s.a, s.st, { filename: 'statement.csv', bytes: Buffer.from('date,amount\n2026-11-01,120.00\n') });
  const b = brain([
    () => call('plan', { steps: ['ask for the statement'] }),
    () => call('ask_file', { what: 'the October statement', why: 'to check the closing balance' }),
    (m) => { const id = /\[source_document:([0-9a-f-]+)\]/.exec(lastTool(m))?.[1] ?? 'none'; return call('report', { summary: lastTool(m), steps: [{ n: 1, outcome: 'found', refs: [`source_document:${id}`] }], evidence: [{ ref: `source_document:${id}`, note: 'the file the person gave' }] }); },
  ]);
  const taskId = await startTask(s.a, 'admin', 'Check the October statement', { threadId: thread });
  const done = runTask(s.a, { brain: b, st: s.st, jev } as TeamDeps, taskId);
  let f; for (let i = 0; i < 100 && !f; i++) { [f] = await openForms(s.a, thread); await new Promise((ok) => setTimeout(ok, 50)); }
  expect(f!.spec.title).toContain('the October statement'); expect(f!.spec.fields[0].type).toBe('file');
  await answerForm(s.a, f!.id, { file: doc.id }, false);
  const t = await done;
  expect(t.status).toBe('done'); expect(t.result?.summary).toContain('statement.csv'); expect(t.result?.summary).toContain(`[source_document:${doc.id}]`);
  expect((t.result?.evidence ?? []).some((e) => e.ref === `source_document:${doc.id}`)).toBe(true);
});

const login = async (s: Session, site: { url: string }, id: string) => { await s.page.goto(`${site.url}/login?next=${encodeURIComponent(`/s/${id}/`)}`); await s.act({ action: 'login' }); };

test.skipIf(!findBrowser())('a person driving the browser: a picture of the page, their keys and clicks go in, and a post they make passes only while they drive (and is listed); once handed back, the same post is stopped again', async () => {
  const site = await startScenarioSite();
  const s = await Session.open(site.url, { username: USER, password: PASSWORD }, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
  try {
    await login(s, site, 'terms'); // a page whose button posts (an agreement): a write, which a helper may never make
    const shot = await s.screenshot();
    expect(shot.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8'); expect(shot.width).toBe(1100); expect(shot.url).toBe('/s/terms/');
    const press = async (keys: string[]) => { for (const k of keys) await s.input(k === 'Space' || k === 'Tab' || k === 'Enter' ? { kind: 'key', key: k } : { kind: 'type', text: k }); };
    // not driving: the helper's own attempt is stopped
    await press(['Tab', 'Space', 'Tab', 'Enter']);
    expect(s.blocked).toEqual(['write: /s/terms/accept']); expect(site.ctx.log).not.toContain('terms-accepted'); expect(s.personPosts).toEqual([]);
    // a person is driving: it goes through, once, and is on the record
    await login(s, site, 'terms');
    s.takeover = true;
    await press(['Tab', 'Space', 'Tab', 'Enter']);
    expect(site.ctx.log).toContain('terms-accepted'); expect(s.personPosts).toEqual(['/s/terms/accept']);
    // handed back: stopped again
    s.takeover = false; s.blocked.length = 0; site.ctx.log.length = 0;
    await login(s, site, 'terms');
    await press(['Tab', 'Space', 'Tab', 'Enter']);
    expect(s.blocked).toEqual(['write: /s/terms/accept']); expect(site.ctx.log).not.toContain('terms-accepted');
    // a person cannot use it to leave the site, press odd keys, or click outside the page
    await expect(s.input({ kind: 'key', key: 'F12' })).rejects.toThrow('cannot be pressed');
    await expect(s.input({ kind: 'click', x: 5000, y: 5 })).rejects.toThrow('outside');
    await s.page.setContent(`<a href="http://evil.example/x" style="display:block;width:300px;height:100px">out</a>`, { waitUntil: 'load' });
    await s.input({ kind: 'click', x: 20, y: 20 });
    expect(s.blocked.some((b) => b.startsWith('off-site'))).toBe(true);
  } finally { await s.close(); await site.close(); }
});

test.skipIf(!findBrowser())('the full take-over: the helper meets a check only a person can pass and asks; the person sees the page, clicks the box, hands back; the helper carries on; the view is closed, audited and counted (never what was typed)', async () => {
  const s = await setup();
  await setPortalsOn(s.a, true);
  const p = await addPortal(s.a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: USER, password: PASSWORD, understood: true });
  const thread = crypto.randomUUID();
  const site = await startScenarioSite();
  let session!: Session;
  const machine: Machine = {
    async start(_u, creds) {
      session = await Session.open(site.url, creds, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
      await session.page.goto(`${site.url}/login?next=${encodeURIComponent('/s/captcha/')}`);
      const t0 = Date.now();
      return { snapshot: () => session.snapshot(), act: (x) => session.act(x), readFile: (n) => session.readFile(n), files: async () => [], blocked: async () => session.blocked, stop: async () => { await session.close(); }, seconds: () => (Date.now() - t0) / 1000,
        view: { screenshot: () => session.screenshot(), input: (i) => session.input(i), takeover: async (on) => { session.takeover = on; } } };
    },
  };
  const decide = async (_sys: string, user: string): Promise<string> => {
    const done = user.split('What you have done so far:')[1] ?? '';
    if (ref(user, 'textbox', /Password/) !== null) return json({ action: 'login' });
    if (/I am not a robot/.test(user) && !/took over the browser/.test(done)) return json({ action: 'need_takeover', question: 'Please tick "I am not a robot" and hand back.' });
    const cont = ref(user, 'link', /continue/i);
    if (cont && !/Clicked/.test(done)) return json({ action: 'click', ref: cont });
    return json({ action: 'done', answer: 'Got past the check and reached the status page.' });
  };
  const person = (async () => {
    for (let i = 0; i < 200; i++) {
      const [f] = await openForms(s.a, thread);
      if (f?.spec.takeover) {
        const shot = await viewShot(s.a, thread, f.id);
        expect(shot.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
        expect(session.takeover).toBe(true);
        const box = (await session.page.locator('input[type=checkbox]').boundingBox())!;
        await viewInput(s.a, thread, f.id, { kind: 'click', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
        await viewInput(s.a, thread, f.id, { kind: 'type', text: 'a-secret-typed-by-the-person' });
        const card = formCards(C, [f]);
        expect(card).toContain(`/chat/t/${thread}/takeover/${f.id}`); expect(card).toContain('Hand back'); expect(card).toContain('Open the live view');
        await answerForm(s.a, f.id, {}, false); // hand back
        return f.id;
      }
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error('no take-over question appeared');
  })();
  try {
    const out = await runPortal(s.a, { machine, st: s.st, decide }, { portal: p.name, goal: 'Get the delivery status', requestedBy: 'agent:admin', threadId: thread });
    const formId = await person;
    expect(out.status).toBe('done'); expect(out.answer).toContain('status page');
    expect(site.ctx.log).toContain('captcha-click'); // the person's click really reached the page
    expect(session.takeover).toBe(false);
    await expect(viewFor(s.a, thread, formId)).rejects.toThrow('not open any more'); // the view is closed
    const ended = (await s.a.dal.find<{ after: { inputs: number } }>('audit_log', { action: 'portal.takeover_ended' }))[0];
    expect(ended.after.inputs).toBe(2); // a count of what they did
    expect(await s.a.dal.find('audit_log', { action: 'portal.takeover_started' })).toHaveLength(1);
    expect(JSON.stringify(await s.a.dal.find('audit_log'))).not.toContain('a-secret-typed-by-the-person'); // never what was typed
    expect(JSON.stringify(await s.a.dal.find('form_requests'))).not.toContain('a-secret-typed-by-the-person');
  } finally { await site.close(); }
});

test('nobody takes over: the helper stops and says nobody did; without a live browser it cannot even ask', async () => {
  const s = await setup();
  await setPortalsOn(s.a, true);
  const p = await addPortal(s.a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: USER, password: PASSWORD, understood: true });
  const noView: Machine = { start: async () => ({ snapshot: async () => ({ url: '/', title: '', text: 'I am not a robot', elements: [] }), act: async () => '', files: async () => [], blocked: async () => [], stop: async () => undefined, seconds: () => 1 }) };
  const out = await runPortal(s.a, { machine: noView, st: s.st, decide: async () => json({ action: 'need_takeover', question: 'Please tick the box.' }) }, { portal: p.name, goal: 'Get the status', requestedBy: 'agent:admin', threadId: crypto.randomUUID() });
  expect(out.status).toBe('needs_person'); expect(out.answer).toContain('nobody took over');
  expect(SCENARIOS.some((x) => x.id === 'captcha')).toBe(true);
});
