import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { newThread } from '../chat/chat.ts';
import { askForm } from '../chat/forms.ts';
import type { ViewInput } from '../evals/portal/browser.ts';
import type { LiveLink } from '../evals/portal/live.ts';
import { actGate, captionOf, closeScreen, drive, frameOf, handBack, joinLive, limits, liveInput, openScreen, rules, setActing, screenNote, screensFor, setAway, setTakeable, stepGate, takeOver } from '../portals/screens.ts';
import { SCREEN_CSP_HASH } from '../web/screenview.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Helper screens (founder, 15 Nov 2026): who may watch, who may drive and when, that nothing typed is recorded, and what the pages and routes say. The machine is a script that records what
// it was asked; the real-browser test is in screens-ui.test.ts.
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
function machine() {
  const calls: string[] = [], inputs: ViewInput[] = [], life = { extended: 0 };
  // the live link: what was sent to the machine, who is listening, and a way to push a picture in
  const sent: Record<string, unknown>[] = []; const link = { opened: 0, closed: 0, takeovers: 0 }; const onFrame: ((b: Buffer) => void)[] = [], onClose: (() => void)[] = [];
  const live = async (): Promise<LiveLink> => { link.opened++; return { onFrame: (cb) => void onFrame.push(cb), onClose: (cb) => void onClose.push(cb), send: (m) => void ((m as { t?: string }).t === 'takeover' ? link.takeovers++ : sent.push(m as Record<string, unknown>)), close: () => { link.closed++; } }; };
  return { calls, inputs, life, sent, link, push: (b: Buffer) => onFrame.forEach((f) => f(b)), view: { live, extend: async () => { life.extended++; }, screenshot: async () => ({ jpeg: JPEG, width: 1100, height: 800, url: '/page' }), input: async (i: ViewInput) => { inputs.push(i); calls.push(`input:${i.kind}`); }, takeover: async (on: boolean) => { calls.push(`takeover:${on}`); } } };
}
async function setup() {
  const db = await appDb(), o = await org(db), admin = o.actor;
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const other = await org(db, 'b@x.test');
  return { db, o, admin, employee: await authenticate(db, e.token), other: other.actor };
}
const open = (a: Parameters<typeof openScreen>[0], o: Partial<Parameters<typeof openScreen>[1]> & { view?: ReturnType<typeof machine>['view'] } = {}) => {
  const runId = randomUUID();
  openScreen(a, { runId, kind: 'browser', agent: 'research', title: 'Supplier site', thread: () => null, adminOnly: false, ...o });
  return runId;
};
const saved = { ...limits };
afterEach(() => { Object.assign(limits, saved); rules.adminOnlyScreens = false; });

test('who may watch: this organisation only, and admins only when a signed-in site or a document could be on the screen; a screen you may not see looks the same as one that is not there', async () => {
  const s = await setup(), m = machine();
  const pub = open(s.admin, { view: m.view }), priv = open(s.admin, { view: m.view, adminOnly: true });
  expect(screensFor(s.employee).map((x) => x.runId).sort(), 'for now every member sees every screen').toEqual([pub, priv].sort());
  rules.adminOnlyScreens = true; // the privacy switch, for real customers
  expect(screensFor(s.admin).map((x) => x.runId).sort()).toEqual([pub, priv].sort());
  expect(screensFor(s.employee).map((x) => x.runId)).toEqual([pub]);
  expect(screensFor(s.other)).toEqual([]); // another organisation sees nothing
  expect((await frameOf(s.employee, pub)).gone).toBe(false);
  expect(await frameOf(s.employee, priv)).toEqual({ gone: true });
  expect(await frameOf(s.other, pub)).toEqual({ gone: true });
  setTakeable(s.admin, pub, true); setTakeable(s.admin, priv, true);
  await expect(takeOver(s.employee, priv)).rejects.toThrow('not open any more');
  await expect(takeOver(s.other, pub)).rejects.toThrow('not open any more');
  const f = await frameOf(s.employee, pub);
  expect(f.gone === false && f.kind === 'browser' && f.jpeg === JPEG.toString('base64') && f.width === 1100).toBe(true);
  await closeScreen(s.admin, pub); await closeScreen(s.admin, priv);
  expect(screensFor(s.admin)).toEqual([]);
  // an ended screen leaves its last picture for a minute, to whoever could see it, and to nobody else
  expect(await frameOf(s.admin, pub)).toMatchObject({ gone: true, last: JPEG.toString('base64'), width: 1100, height: 800 });
  expect(await frameOf(s.employee, pub)).toMatchObject({ gone: true, last: JPEG.toString('base64') });
  expect(await frameOf(s.employee, priv), 'admins only while the switch is on').toEqual({ gone: true });
  expect(await frameOf(s.other, pub), 'another business sees nothing').toEqual({ gone: true });
});

test('taking over is immediate: hands go in at once unless the helper is in the middle of an action (then the moment it ends), its next action is dropped, only one person drives, nothing typed is recorded, and the helper is told', async () => {
  const s = await setup(), m = machine(), runId = open(s.admin, { view: m.view });
  await expect(takeOver(s.employee, runId)).rejects.toThrow('not right now'); // the helper is not working by its model yet
  setTakeable(s.admin, runId, true);
  // the helper is in the middle of an action: the person is let in the moment it ends
  setActing(s.admin, runId, true);
  await takeOver(s.employee, runId);
  expect(m.calls, 'the helper\'s own action is still running: nothing switched on yet').toEqual([]);
  await expect(drive(s.employee, runId, { kind: 'click', x: 5, y: 5 })).rejects.toThrow('finishing its step');
  setActing(s.admin, runId, false);
  for (let i = 0; i < 50 && !m.calls.includes('takeover:true'); i++) await sleep(20);
  expect(m.calls).toEqual(['takeover:true']);
  expect(actGate(s.admin, runId), 'what the helper decides next is dropped, not done on a page that changed').toBe(true);
  await expect(takeOver(s.admin, runId)).rejects.toThrow('Someone else');
  expect(screensFor(s.employee)[0].taken).toEqual({ mine: true, driving: true }); expect(screensFor(s.admin)[0].taken).toEqual({ mine: false, driving: true });
  const gate = stepGate(s.admin, runId, () => false), back = gate(); // the helper reaches the top of its next step: it waits
  await expect(drive(s.admin, runId, { kind: 'click', x: 5, y: 5 })).rejects.toThrow('Press "Take over" first'); // not the person who is driving
  await drive(s.employee, runId, { kind: 'click', x: 120, y: 340 });
  await drive(s.employee, runId, { kind: 'type', text: 'a-private-figure-1234' });
  expect(m.inputs.map((i) => i.kind)).toEqual(['click', 'type']);
  expect(m.life.extended, 'watching and driving keep the machine alive, but only asked once a minute').toBe(1);
  const f = await frameOf(s.employee, runId);
  expect(f.gone === false && f.events.map((e) => e.text)).toEqual(['You clicked', 'You typed']);
  expect(f.gone === false && f.events[0].x === 120 && f.events[0].y === 340).toBe(true);
  expect(JSON.stringify(f)).not.toContain('a-private-figure');
  await expect(handBack(s.other, runId)).rejects.toThrow('not open any more');
  await handBack(s.employee, runId);
  const note = await back;
  expect(note).toContain('2 clicks and keys'); expect(note).toContain('exactly as they left it');
  expect(m.calls.at(-1)).toBe('takeover:false'); // the helper's writes are stopped again
  expect(actGate(s.admin, runId)).toBe(false); expect(await gate(), 'told once').toBeNull();
  const audit = JSON.stringify(await s.admin.dal.find('audit_log'));
  expect(audit).toContain('screen.takeover_started'); expect(audit).toContain('screen.takeover_ended'); expect(audit).toContain('"inputs":2'); expect(audit).not.toContain('a-private-figure');
  await closeScreen(s.admin, runId);
  // idle (between the helper's jobs, or while it waits for a model): in at once, no waiting for anything
  const n = machine(), idle = open(s.admin, { view: n.view }); setTakeable(s.admin, idle, true);
  await takeOver(s.employee, idle);
  expect(n.calls, 'switched on at once').toEqual(['takeover:true']);
  await drive(s.employee, idle, { kind: 'click', x: 1, y: 1 });
  await closeScreen(s.admin, idle);
});

test('the live link: one link for everyone watching, pictures reach each viewer (a slow one misses some), input counts only from the one driving, only clicks and keys are counted, and the link closes with the last viewer', async () => {
  const s = await setup(), m = machine(), runId = open(s.admin, { view: m.view }); setTakeable(s.admin, runId, true);
  const got = { a: [] as Buffer[], b: [] as Buffer[] }; let slow = false, closedB = 0;
  const leaveA = await joinLive(s.employee, runId, { send: (j) => void got.a.push(j), busy: () => false, close: () => undefined });
  const leaveB = await joinLive(s.admin, runId, { send: (j) => void got.b.push(j), busy: () => slow, close: () => void closedB++ });
  expect(m.link.opened, 'one link for two viewers').toBe(1);
  m.push(Buffer.from('f1')); slow = true; m.push(Buffer.from('f2')); slow = false; m.push(Buffer.from('f3'));
  expect(got.a.map(String)).toEqual(['f1', 'f2', 'f3']); expect(got.b.map(String), 'a viewer that cannot keep up misses a picture').toEqual(['f1', 'f3']);
  await expect(joinLive(s.other, runId, { send: () => undefined, busy: () => false, close: () => undefined })).rejects.toThrow('not open any more'); // another business: nothing
  // input: not before taking over, not from anyone else, nothing that is not a mouse, wheel or key
  liveInput(s.employee, runId, { t: 'down', x: 5, y: 5 }); expect(m.sent, 'not driving yet').toEqual([]);
  await takeOver(s.employee, runId);
  liveInput(s.admin, runId, { t: 'down', x: 5, y: 5 }); expect(m.sent, 'not the driver').toEqual([]);
  liveInput(s.employee, runId, { t: 'rm -rf' }); liveInput(s.employee, runId, { t: 'key', k: 'NotAKey', d: 'down' }); liveInput(s.employee, runId, 'text'); expect(m.sent).toEqual([]); expect(m.link.takeovers, 'taking over is switched on over the link, once').toBe(1);
  liveInput(s.employee, runId, { t: 'move', x: 10.4, y: 20 }); liveInput(s.employee, runId, { t: 'down', x: 10, y: 20, b: 'right' }); liveInput(s.employee, runId, { t: 'up', x: 10, y: 20 });
  liveInput(s.employee, runId, { t: 'wheel', dx: 0, dy: 99999 }); liveInput(s.employee, runId, { t: 'key', k: 'a', d: 'down' }); liveInput(s.employee, runId, { t: 'key', k: 'a', d: 'up' });
  liveInput(s.employee, runId, { t: 'key', k: ' ', d: 'down' }); liveInput(s.employee, runId, { t: 'text', s: 'a-private-figure-1234' });
  expect(m.sent).toEqual([{ t: 'move', x: 10, y: 20 }, { t: 'down', x: 10, y: 20, b: 'right' }, { t: 'up', x: 10, y: 20, b: 'left' }, { t: 'wheel', dx: 0, dy: 2000 }, { t: 'key', k: 'a', d: 'down' }, { t: 'key', k: 'a', d: 'up' }, { t: 'key', k: 'Space', d: 'down' }, { t: 'text', s: 'a-private-figure-1234' }]);
  await handBack(s.employee, runId);
  liveInput(s.employee, runId, { t: 'down', x: 1, y: 1 }); expect(m.sent, 'handed back: dropped').toHaveLength(8);
  const audit = JSON.stringify(await s.admin.dal.find('audit_log')), evs = await frameOf(s.employee, runId);
  expect(audit).toContain('"inputs":4'); // a click, two key presses (a, space) and some typing: counted, not what
  expect(audit).not.toContain('a-private-figure'); expect(JSON.stringify(evs)).not.toContain('a-private-figure');
  leaveA(); expect(m.link.closed, 'one viewer left: the link stays').toBe(0);
  leaveB(); expect(m.link.closed, 'the last viewer left: the link closes').toBe(1);
  // the screen ends while someone watches: they are let go
  const n = machine(), id2 = open(s.admin, { view: n.view }); let ended = 0;
  await joinLive(s.admin, id2, { send: () => undefined, busy: () => false, close: () => void ended++ });
  await closeScreen(s.admin, id2); expect(ended).toBe(1); expect(n.link.closed).toBe(1);
});

test('a take-over that nobody finishes ends by itself (quiet, or too long), when the helper is stopped, and when the job ends; a helper that is waiting for an answer can be driven at once', async () => {
  const s = await setup();
  limits.checkMs = 10; limits.idleMs = 60; limits.maxMs = 5_000;
  let m = machine(), id = open(s.admin, { view: m.view }); setTakeable(s.admin, id, true);
  await takeOver(s.employee, id);
  const note = await stepGate(s.admin, id, () => false)(); // activates, then the person goes quiet
  expect(note).toContain('when time ran out'); expect(m.calls).toEqual(['takeover:true', 'takeover:false']);
  expect(screensFor(s.admin)[0].taken).toBeNull();
  await closeScreen(s.admin, id);

  limits.idleMs = 5_000; limits.maxMs = 80;
  m = machine(); id = open(s.admin, { view: m.view }); setTakeable(s.admin, id, true);
  await takeOver(s.employee, id); await stepGate(s.admin, id, () => false)(); expect(m.calls.at(-1)).toBe('takeover:false'); // five minutes in real life: the machine has a clock of its own
  await closeScreen(s.admin, id);

  limits.maxMs = 5_000;
  m = machine(); id = open(s.admin, { view: m.view }); setTakeable(s.admin, id, true);
  await takeOver(s.employee, id);
  let stop = false; const gated = stepGate(s.admin, id, () => stop)(); await sleep(60); stop = true; await gated;
  expect(m.calls).toEqual(['takeover:true', 'takeover:false']); // Stop ends it
  await closeScreen(s.admin, id);

  m = machine(); id = open(s.admin, { view: m.view }); setTakeable(s.admin, id, true);
  setAway(s.admin, id, true); // it asked a person something and is not touching the browser
  await takeOver(s.employee, id);
  expect(m.calls).toEqual(['takeover:true']);
  await drive(s.employee, id, { kind: 'key', key: 'Tab' });
  await closeScreen(s.admin, id); // the job ends while a person drives: handed back, audited
  expect(m.calls.at(-1)).toBe('takeover:false');
  expect(JSON.stringify(await s.admin.dal.find('audit_log'))).toContain('"how":"finished"');
});

test('the cursor shows only what the helper really did; words never carry what was typed; a computer shows a terminal that nobody can take over', async () => {
  const s = await setup(), m = machine(), id = open(s.admin, { view: m.view });
  screenNote(s.admin, id, { kind: 'click', x: 300, y: 200, text: captionOf({ action: 'click', ref: 3 }, 'Download price list') });
  screenNote(s.admin, id, { kind: 'type', text: captionOf({ action: 'type', ref: 4, text: 'hunter2-password' }, 'Password') });
  const f = await frameOf(s.admin, id, 0);
  expect(f.gone === false && f.events.map((e) => e.text)).toEqual(['Opening "Download price list"', 'Typing in "Password"']);
  expect(JSON.stringify(f)).not.toContain('hunter2');
  expect(captionOf({ action: 'goto', text: 'https://quotes.example.test/page/2/?token=secret123' }, '')).toBe('Going to /page/2/'); // the path only: an address can carry a secret
  expect(captionOf({ action: 'goto', text: '/' }, '')).toBe('Going to the home page');
  expect(f.gone === false && (await frameOf(s.admin, id, f.seq))).toMatchObject({ events: [] }); // only what is new
  for (let i = 0; i < 100; i++) screenNote(s.admin, id, { kind: 'wait', text: 'Waiting' });
  const all = await frameOf(s.admin, id, 0); expect(all.gone === false && all.events.length).toBe(limits.events);
  await closeScreen(s.admin, id);

  const run = randomUUID(), thread = await newThread(s.admin, { title: 'x', agent: null });
  await s.admin.dal.insert('portal_runs', { id: run, kind: 'computer', portal_id: null, goal: 'Add up the figures', requested_by: 'agent:admin', task_id: null, thread_id: thread, how: 'model' });
  await s.admin.dal.update('portal_runs', { steps: [{ action: 'shell', name: 'python totals.py', result: 'exit 0' }, { action: 'keep', name: 'totals.xlsx', result: 'Will keep totals.xlsx (5000 bytes).' }] }, { id: run });
  openScreen(s.admin, { runId: run, kind: 'terminal', agent: 'admin', title: 'Computer', thread: () => thread, adminOnly: false });
  const t = await frameOf(s.employee, run);
  expect(t.gone === false && t.kind === 'terminal' && t.lines).toEqual(['$ python totals.py', '  exit 0', '$ keep totals.xlsx', '  Will keep totals.xlsx (5000 bytes).']);
  expect(screensFor(s.employee, thread).map((x) => x.runId)).toEqual([run]); expect(screensFor(s.employee, randomUUID())).toEqual([]);
  setTakeable(s.admin, run, true);
  await expect(takeOver(s.employee, run)).rejects.toThrow('not right now');
  await closeScreen(s.admin, run);
});

test('the pages and routes: a stage with layouts in the chat, JSON for pictures, take-over over HTTP, and the script allowed only by its hash', async () => {
  const s = await setup(), m = machine();
  const thread = await newThread(s.admin, { title: 'Supplier site', agent: null });
  const pub = open(s.admin, { view: m.view, thread: () => thread }), priv = open(s.admin, { view: m.view, adminOnly: true, agent: 'sales', title: 'Signed-in site' });
  setTakeable(s.admin, pub, true); setTakeable(s.admin, priv, true); rules.adminOnlyScreens = true;
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = () => { const jar: Record<string, string> = {}; return async (path: string, body?: Record<string, string>) => { const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } }); for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } return { res, text: await res.text() }; }; };
    const admin = client(), employee = client();
    await admin('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    await employee('/login', { email: 'e@x.test', password: PW });
    // The chat: layouts (off by default), the stage, the script by its hash; the picture allowed as data
    const chat = await admin(`/chat/t/${thread}`);
    expect(chat.text).toContain('data-layout="side"'); expect(chat.text).toContain('class="screen-panel screen-stage"'); // always there, beside the chat
    for (const k of ['side', 'top', 'theater']) expect(chat.text).toContain(`data-layout="${k}"`);
    expect(chat.text).not.toContain('data-layout="off"');
    expect((chat.text.match(/class="helpcard"/g) ?? []).length).toBe(6); expect(chat.text).toContain('class="screen-tab on">Home</button>'); // Home first, six helpers, what each does
    expect(chat.text).toContain('Ask first'); expect(chat.text).toContain('AI calls'); // the plain facts (the AI calls line is for admins)
    const csp = chat.res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain(SCREEN_CSP_HASH); expect(csp).toContain("img-src 'self' data:"); expect(csp).not.toContain("'unsafe-inline'; script"); expect(csp).not.toContain('unsafe-eval');
    // JSON: the list for a chat, a picture with what happened, nothing for what you may not see
    const list = JSON.parse((await employee(`/screens?thread=${thread}`)).text) as { screens: { runId: string }[] };
    expect(list.screens.map((x) => x.runId)).toEqual([pub]);
    expect(JSON.parse((await employee('/screens')).text).screens.map((x: { runId: string }) => x.runId)).toEqual([pub]);
    expect(JSON.parse((await employee(`/screens/${priv}/frame`)).text)).toEqual({ gone: true });
    expect(JSON.parse((await employee(`/screens/${pub}/frame`)).text)).toMatchObject({ gone: false, kind: 'browser', jpeg: JPEG.toString('base64') });
    expect((await employee(`/screens/${priv}`)).res.headers.get('location')).toBe('/chat'); // not yours: the page is not there
    const page = (await employee(`/screens/${pub}`)).text; expect(page).toContain('data-fixed="1"'); expect(page).toContain('Take over');
    // Take over over HTTP
    expect((await employee(`/screens/${pub}/input`, { kind: 'click', x: '1', y: '1' })).res.status).toBe(409);
    expect((await employee(`/screens/${pub}/takeover`, { on: '1' })).res.status).toBe(204);
    const second = await admin(`/screens/${pub}/takeover`, { on: '1' }); expect(second.res.status).toBe(409); expect(second.text).toContain('Someone else');
    expect((await employee(`/screens/${priv}/takeover`, { on: '1' })).res.status).toBe(409);
    expect((await employee(`/screens/${pub}/takeover`, { on: '0' })).res.status).toBe(204);
    expect(m.calls, 'switched on at once, and off again when handed back').toEqual(['takeover:true', 'takeover:false']);
  } finally { server.close(); await closeScreen(s.admin, pub); await closeScreen(s.admin, priv); }
});

test('the live socket: signed in and from this site only, pictures come down, "takeover" and input go up, and another business or a signed-out page gets nothing', async () => {
  const { default: WS } = await import('ws');
  const s = await setup(), m = machine();
  const thread = await newThread(s.admin, { title: 'Live', agent: null });
  const id = open(s.admin, { view: m.view, thread: () => thread }); setTakeable(s.admin, id, true);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const port = (server.address() as AddressInfo).port, base = `http://127.0.0.1:${port}`;
    const cookieOf = async (email: string, code?: string) => { const r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email, password: PW, ...(code ? { code } : {}) }) }); return r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; '); };
    const employee = await cookieOf('e@x.test');
    const open = (cookie: string | null, o: { origin?: string; path?: string } = {}) => new Promise<{ ws?: import('ws').WebSocket; status?: number; closeCode?: number }>((ok) => {
      const ws = new WS(`ws://127.0.0.1:${port}${o.path ?? `/screens/${id}/live`}`, { headers: { ...(cookie ? { cookie } : {}), ...(o.origin ? { origin: o.origin } : {}) } });
      ws.once('open', () => ok({ ws })); ws.once('unexpected-response', (_q, res) => ok({ status: res.statusCode })); ws.once('error', () => undefined);
    });
    expect((await open(null)).status, 'signed out').toBe(401);
    expect((await open(employee, { origin: 'https://evil.example.test' })).status, 'a page from another site').toBe(403);
    expect((await open(employee, { path: '/screens/not-a-screen/live' })).status).toBe(404);
    const got: Buffer[] = [], texts: string[] = [];
    const { ws } = await open(employee, { origin: base }); expect(ws, 'a member of this business may watch').toBeTruthy();
    ws!.on('message', (d, bin) => { if (bin) got.push(Buffer.from(d as Buffer)); else texts.push(String(d)); });
    for (let i = 0; i < 50 && m.link.opened === 0; i++) await sleep(20);
    expect(m.link.opened).toBe(1);
    m.push(Buffer.from('frame-1')); for (let i = 0; i < 50 && !got.length; i++) await sleep(20);
    expect(got.map(String)).toEqual(['frame-1']); // a picture arrives as it is made
    ws!.send(JSON.stringify({ t: 'down', x: 1, y: 2 })); await sleep(150); expect(m.sent, 'not driving yet: dropped').toEqual([]);
    ws!.send(JSON.stringify({ t: 'takeover' })); ws!.send(JSON.stringify({ t: 'down', x: 30, y: 40 })); ws!.send(JSON.stringify({ t: 'key', k: 'b', d: 'down' })); // one click does both: takes over, then clicks
    for (let i = 0; i < 100 && m.sent.length < 2; i++) await sleep(20);
    expect(m.sent).toEqual([{ t: 'down', x: 30, y: 40, b: 'left' }, { t: 'key', k: 'b', d: 'down' }]);
    ws!.send(JSON.stringify({ t: 'takeover' })); await sleep(150); expect(texts.join(' ')).toContain('already driving'); // said plainly, not silently
    ws!.send(JSON.stringify({ t: 'handback' })); await sleep(200);
    ws!.send(JSON.stringify({ t: 'down', x: 1, y: 1 })); await sleep(150); expect(m.sent).toHaveLength(2);
    ws!.close(); for (let i = 0; i < 50 && m.link.closed === 0; i++) await sleep(20);
    expect(m.link.closed, 'the last viewer left: the machine link closes').toBe(1);
  } finally { server.close(); await closeScreen(s.admin, id); }
});

test('quiet hand-back: when the helper asked for a person on the screen, a few quiet seconds after the person has acted give it back and close the card; with no question open nothing is taken from them', async () => {
  Object.assign(limits, { checkMs: 20, autoBackMs: 120 });
  const s = await setup(), m = machine();
  const thread = await newThread(s.admin, { title: 'Site', agent: null });
  const run = open(s.admin, { view: m.view, thread: () => thread });
  setTakeable(s.admin, run, true);
  // 1. a question is open
  const asking = askForm(s.admin.dal, { spec: { title: 'A person is needed on the page', fields: [], takeover: { runId: run } }, runId: run, threadId: thread, waitMs: 30_000 });
  await takeOver(s.admin, run);
  await joinLive(s.admin, run, { send: () => undefined, busy: () => false, close: () => undefined });
  liveInput(s.admin, run, { t: 'down', x: 5, y: 5 }); liveInput(s.admin, run, { t: 'up', x: 5, y: 5 });
  expect(await Promise.race([asking, sleep(2000).then(() => 'still waiting')])).toMatchObject({ values: {} }); // answered without a button
  expect(screensFor(s.admin)[0].taken).toBeNull();
  expect((await s.admin.dal.find<{ status: string }>('form_requests'))[0].status).toBe('answered');
  // 2. no question: the person simply took over, and keeps it however long they pause
  await takeOver(s.admin, run);
  liveInput(s.admin, run, { t: 'down', x: 5, y: 5 });
  await sleep(500);
  expect(screensFor(s.admin)[0].taken).toMatchObject({ mine: true });
  await closeScreen(s.admin, run);
});
