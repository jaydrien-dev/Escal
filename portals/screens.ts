import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Action, ViewInput } from '../evals/portal/browser.ts';
import { cleanInput, type LiveLink } from '../evals/portal/live.ts';
import { settleTakeover, takeoverAsked } from '../chat/forms.ts';
import type { MachineView } from './takeover.ts';

// Helper screens (founder, 15 Nov 2026): while a helper works on a site or on its own computer, its screen can be watched, small on the Helpers page and large in the chat, and a person
// can take over from exactly where it stopped. Rules, all enforced here and not in the page:
//  - nothing is recorded: a picture is made only while someone asks for one, and is never stored;
//  - every picture goes through this server, after the same checks as any page (this organisation, and admins only when the screen could show a signed-in site or a document);
//  - a person's hands go in only after they said "Take over" and the helper has stopped at the end of its step, so two of them never drive at once;
//  - the helper's own writes stay stopped; only what the person does themselves passes (as it always did in the take-over), and what they type is never recorded, only how many keys and clicks;
//  - a take-over ends by itself when the person goes quiet or after five minutes (the machine has a clock of its own), and when the job ends or is stopped.
export type ScreenKind = 'browser' | 'terminal';
export interface ScreenEvent { seq: number; by: 'helper' | 'person'; kind: Action['action'] | 'person'; x?: number; y?: number; text: string }
interface Taken { by: string; since: number; lastInput: number; inputs: number; paused: boolean }
/** One person looking at the live screen (a browser tab). The hub sends it pictures and drops them for one that cannot keep up. */
export interface Viewer { send(jpeg: Buffer): void; busy(): boolean; close(): void }
interface Entry {
  acting: boolean /* the helper is in the middle of an action */; viewers: Set<Viewer>; link?: LiveLink; linking?: Promise<void>;
  run: string /* the job running on this screen now (a helper's several jobs share one screen) */; a: Actor; runId: string; kind: ScreenKind; agent: string | null; title: string; thread: () => string | null; adminOnly: boolean; view?: MachineView; takeable: boolean; away: boolean;
  ending?: Promise<void>; kept: number; startedAt: number; seq: number; events: ScreenEvent[]; taken: Taken | null; timer?: NodeJS.Timeout; returned: { inputs: number; how: string } | null; frame: { at: number; p: Promise<Shot> } | null;
}
type Shot = { jpeg: Buffer; width: number; height: number; url: string };
/** Privacy switches. OFF for now (founder, 15 Nov 2026: "I'm trying to test functionality"): every member of the organisation may see and take over any screen. Turn `adminOnlyScreens` back on before real customers (docs/before-launch.md). */
export const rules = { adminOnlyScreens: false };
/** Tunable for tests. */
export const limits = { idleMs: 5 * 60_000, maxMs: 45 * 60_000, checkMs: 2_000, autoBackMs: 8_000, frameMs: 350, events: 60 };
const live = new Map<string, Entry>();
const key = (tenant: string, runId: string) => `${tenant}:${runId}`;

export interface ScreenInfo { runId: string; kind: ScreenKind; agent: string | null; title: string; thread: string | null; takeable: boolean; startedAt: number; taken: null | { mine: boolean; driving: boolean } }
const info = (a: Actor, e: Entry): ScreenInfo => ({ runId: e.runId, kind: e.kind, agent: e.agent, title: e.title, thread: e.thread(), takeable: e.takeable && !!e.view, startedAt: e.startedAt, taken: e.taken ? { mine: e.taken.by === a.profileId, driving: e.taken.paused } : null });
const visible = (a: Actor, e: Entry) => e.a.dal.tenantId === a.dal.tenantId && (!e.adminOnly || !rules.adminOnlyScreens || a.role === 'admin');

// --- the helper's side ----------------------------------------------------------------------------------------------------------------------------
export function openScreen(a: Actor, o: { run?: string; runId: string; kind: ScreenKind; agent: string | null; title: string; thread: () => string | null; adminOnly: boolean; view?: MachineView }): void {
  const k = key(a.dal.tenantId, o.runId), old = live.get(k);
  if (old) { old.view = o.view; old.frame = null; old.adminOnly = old.adminOnly || o.adminOnly; return; } // a second machine for the same job (a recipe that failed): same screen
  live.set(k, { a, ...o, run: o.run ?? o.runId, takeable: false, away: false, acting: false, viewers: new Set(), kept: 0, startedAt: Date.now(), seq: 0, events: [], taken: null, returned: null, frame: null });
}
/** Someone is watching or driving: the machine lives on (renewed at most once a minute). */
const keep = (e: Entry) => { const n = Date.now(); if (n - e.kept > 60_000) { e.kept = n; void e.view?.extend?.().catch(() => undefined); } };
const mine = (a: Actor, runId: string) => live.get(key(a.dal.tenantId, runId));
/** The screen now belongs to another job of the same helper task (another site): its tab says so, and Stop reaches that job. */
export function setScreenRun(a: Actor, screenId: string, run: string, o: { title?: string; adminOnly?: boolean } = {}): void {
  const e = mine(a, screenId); if (!e) return;
  e.run = run; if (o.title) e.title = o.title; if (o.adminOnly) e.adminOnly = true; e.frame = null;
}
export const currentRun = (a: Actor, screenId: string): string | null => mine(a, screenId)?.run ?? null;
/** A screen that has shown a signed-in site or a document is for admins only from then on. */
export function hideFromEmployees(a: Actor, runId: string): void { const e = mine(a, runId); if (e) e.adminOnly = true; }
/** The helper is (or is no longer) in a step where a person may drive: it is asked something and is not touching the browser, or it works by its model. */
export function setTakeable(a: Actor, runId: string, on: boolean): void { const e = mine(a, runId); if (e) e.takeable = on; }
/** The helper starts or ends an action. A person who took over while it ran gets control the moment it ends. */
export function setActing(a: Actor, runId: string, on: boolean): void { const e = mine(a, runId); if (!e) return; e.acting = on; if (!on && e.taken && !e.taken.paused) void activate(e); }
/** Asked by the helper just before each action: true when a person has taken over (the action is then dropped). */
export const actGate = (a: Actor, runId: string): boolean => !!mine(a, runId)?.taken;
/** Waits (a quarter second at a time) until nobody is driving this screen. */
export async function untilFree(a: Actor, runId: string, shouldStop: () => boolean): Promise<void> { for (;;) { const e = mine(a, runId); if (!e?.taken || shouldStop()) return; await new Promise((ok) => setTimeout(ok, 250)); } }
export function setAway(a: Actor, runId: string, on: boolean): void { const e = mine(a, runId); if (!e) return; e.away = on; if (on && e.taken && !e.taken.paused) void activate(e); }
export function screenNote(a: Actor, runId: string, ev: { kind: ScreenEvent['kind']; x?: number; y?: number; text: string; by?: ScreenEvent['by'] }): void {
  const e = mine(a, runId); if (!e) return;
  e.events.push({ seq: ++e.seq, by: ev.by ?? 'helper', kind: ev.kind, x: ev.x, y: ev.y, text: ev.text.slice(0, 120) });
  if (e.events.length > limits.events) e.events.splice(0, e.events.length - limits.events);
}
/** What an action looks like to a person, in plain words. It never carries what was typed (that can be a password or a private figure). */
export function captionOf(act: Action, name: string): string {
  const n = name ? ` "${name.slice(0, 40)}"` : '';
  switch (act.action) {
    case 'click': return `Opening${n || ' something'}`; case 'type': return `Typing in${n || ' a box'}`; case 'select': return `Choosing from${n || ' a list'}`; case 'hover': return `Pointing at${n || ' something'}`;
    case 'goto': { let p = ''; try { p = new URL(act.text, 'https://x.invalid').pathname; } catch { /* not an address */ } return p && p !== '/' ? `Going to ${p.slice(0, 40)}` : 'Going to the home page'; } // the path only: an address can carry a secret in its query case 'scroll': return 'Scrolling down'; case 'press': return `Pressing ${act.text.slice(0, 12)}`; case 'login': return 'Signing in with the stored login';
    case 'back': return 'Going back'; case 'reload': return 'Reloading the page'; case 'find': return 'Looking for a word on the page'; default: return 'Waiting';
  }
}
/** Called at the top of each of the helper's steps. If a person asked to take over, the helper stops here, with the page exactly as it is, and carries on from the page as they leave it. */
export function stepGate(a: Actor, runId: string, shouldStop: () => boolean): () => Promise<string | null> {
  return async () => {
    const e = mine(a, runId); if (!e) return null;
    if (e.taken) { await activate(e).catch(() => end(e, 'stopped')); while (e.taken && !shouldStop()) await new Promise((ok) => setTimeout(ok, 250)); if (e.taken) await end(e, 'stopped'); await e.ending; }
    const back = e.returned; e.returned = null;
    return back ? `A person took over the browser (${back.inputs} clicks and keys) and handed it back${back.how === 'idle' || back.how === 'time' ? ' when time ran out' : ''}. The page is exactly as they left it: look at it again, and do not repeat what is already done.` : null;
  };
}
/** The last picture of a screen that has just ended, kept for a minute so the chat can leave it on show (a stream that ends leaves the browser with nothing). Not stored anywhere else, never written to disk. */
const parting = new Map<string, { jpeg: Buffer; width: number; height: number; adminOnly: boolean; at: number }>();
const PARTING_MS = 60_000;
export async function closeScreen(a: Actor, runId: string): Promise<void> {
  const e = mine(a, runId); if (!e) return;
  if (e.taken) await end(e, 'finished');
  const l = e.link; e.link = undefined; l?.close(); for (const v of e.viewers) v.close(); e.viewers.clear();
  if (e.kind === 'browser' && e.view) { // the machine is still up here (the runner stops it after this): one last look, at most three seconds
    const s = await Promise.race([e.view.screenshot().catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 3_000))]);
    if (s) parting.set(key(a.dal.tenantId, runId), { jpeg: s.jpeg, width: e.view.size?.width ?? s.width, height: e.view.size?.height ?? s.height, adminOnly: e.adminOnly, at: Date.now() });
  }
  live.delete(key(a.dal.tenantId, runId));
}

// --- take-over ------------------------------------------------------------------------------------------------------------------------------------
async function activate(e: Entry): Promise<void> {
  if (!e.taken || e.taken.paused) return;
  if (e.link) e.link.send({ t: 'takeover', on: true }); // over the live link, in order ahead of the person's first click: no round trip to wait for
  else await e.view?.takeover(true); // from here the person's own posts may pass; before this the helper's writes were still being stopped
  e.taken.paused = true; e.taken.lastInput = Date.now();
}
async function end(e: Entry, how: 'person' | 'idle' | 'time' | 'stopped' | 'finished'): Promise<void> {
  const t = e.taken; if (!t) return;
  e.taken = null; if (e.timer) clearInterval(e.timer); e.timer = undefined;
  e.returned = { inputs: t.inputs, how };
  // The helper waits for this to finish before its next step (see stepGate): its writes must be stopped again before it touches the page.
  e.ending = (async () => {
    if (t.paused) await e.view?.takeover(false).catch(() => undefined); // only if it was ever switched on
    await appendAudit(e.a.dal, { actor: t.by, action: 'screen.takeover_ended', entity: `portal_run:${e.runId}`, after: { how, inputs: t.inputs, seconds: Math.round((Date.now() - t.since) / 1000) } });
  })();
  await e.ending;
}
function find(a: Actor, runId: string): Entry {
  const e = mine(a, runId);
  if (!e || !visible(a, e)) throw new AccountError('That screen is not open any more.'); // not there, and not yours to know about, look the same
  return e;
}
export async function takeOver(a: Actor, runId: string): Promise<void> {
  const e = find(a, runId);
  if (e.kind !== 'browser' || !e.view || !e.takeable) throw new AccountError('You can take over only while the helper is working in a browser, not right now.');
  if (e.taken) throw new AccountError(e.taken.by === a.profileId ? 'You are already driving.' : 'Someone else is driving this screen.');
  e.taken = { by: a.profileId, since: Date.now(), lastInput: Date.now(), inputs: 0, paused: false };
  keep(e);
  e.timer = setInterval(() => { const t = e.taken; if (!t) return; if (Date.now() - t.since > limits.maxMs) void end(e, 'time'); else if (Date.now() - t.lastInput > limits.idleMs) void end(e, 'idle'); else if (t.paused && t.inputs > 0 && Date.now() - t.lastInput > limits.autoBackMs) void autoHandBack(e); }, limits.checkMs);
  e.timer.unref();
  // The audit write and the machine's switch (a round trip to the cloud) run side by side: the first click does not wait for the log.
  await Promise.all([appendAudit(a.dal, { actor: a.profileId, action: 'screen.takeover_started', entity: `portal_run:${runId}` }), e.away || !e.acting ? activate(e) : undefined]); // at once, unless the helper is in the middle of an action (then the moment it ends): its next action is dropped, so nothing it decided earlier is done on a page that has changed
}
// Quiet hand-back: when the helper asked for this (a captcha, a check only a person can pass), the person has done something on the screen and has now left it alone for a few seconds, the screen goes
// back to the helper by itself and the question's card is closed. Without a question open (the person simply took over) nothing is taken away from them.
async function autoHandBack(e: Entry): Promise<void> {
  const ask = await takeoverAsked(e.a.dal, e.runId).catch(() => null);
  if (!ask) return;
  await end(e, 'person');
  await settleTakeover(e.a.dal, ask).catch(() => undefined);
}
export async function handBack(a: Actor, runId: string): Promise<void> {
  const e = find(a, runId);
  if (!e.taken) return;
  if (e.taken.by !== a.profileId && a.role !== 'admin') throw new AccountError('Only the person driving, or an admin, can hand it back.');
  await end(e, 'person');
}
/** The helper's question to the person was answered (Hand back on its card): whoever is driving lets go now, so the helper carries on from the page as it is. */
export async function releaseScreen(a: Actor, runId: string): Promise<void> { const e = mine(a, runId); if (e?.taken) await end(e, 'person'); }
export async function drive(a: Actor, runId: string, i: ViewInput): Promise<void> {
  const e = find(a, runId), t = e.taken;
  if (!t || t.by !== a.profileId) throw new AccountError('Press "Take over" first.');
  if (!t.paused) throw new AccountError('The helper is finishing its step. You can start in a moment.');
  await e.view!.input(i);
  keep(e);
  t.inputs++; t.lastInput = Date.now();
  screenNote(a, runId, { by: 'person', kind: 'person', x: i.kind === 'click' ? i.x : undefined, y: i.kind === 'click' ? i.y : undefined, text: i.kind === 'click' ? 'You clicked' : i.kind === 'type' ? 'You typed' : i.kind === 'key' ? 'You pressed a key' : 'You scrolled' });
}

// --- the viewer's side ----------------------------------------------------------------------------------------------------------------------------
export function screensFor(a: Actor, thread?: string): ScreenInfo[] {
  return [...live.values()].filter((e) => visible(a, e) && (!thread || e.thread() === thread)).sort((x, y) => y.startedAt - x.startedAt).map((e) => info(a, e));
}
export type Frame = { gone: true; last?: string; width?: number; height?: number } | ({ gone: false; seq: number; events: ScreenEvent[]; taken: ScreenInfo['taken']; takeable: boolean; label: string | null } & ({ kind: 'browser'; jpeg: string; width: number; height: number; url: string; stream: boolean; live: boolean } | { kind: 'terminal'; lines: string[] }));
/** One look at a screen, with what happened on it since `after`. Several viewers of the same screen share one picture a few times a second. */
export async function frameOf(a: Actor, runId: string, after = 0, pic = true): Promise<Frame> {
  const e = mine(a, runId);
  if (!e) { // ended: the last picture, for a minute, to whoever could see it
    for (const [k, p] of parting) if (Date.now() - p.at > PARTING_MS) parting.delete(k);
    const p = parting.get(key(a.dal.tenantId, runId));
    return p && (!p.adminOnly || !rules.adminOnlyScreens || a.role === 'admin') ? { gone: true, last: p.jpeg.toString('base64'), width: p.width, height: p.height } : { gone: true };
  }
  if (!visible(a, e)) return { gone: true };
  const i = info(a, e), base = { gone: false as const, seq: e.seq, events: e.events.filter((x) => x.seq > after), taken: i.taken, takeable: i.takeable, label: e.agent };
  if (e.kind === 'terminal') {
    const [run] = await a.dal.find<{ steps: { action: unknown; name?: string; result?: string }[] | null }>('portal_runs', { id: runId });
    const lines = (run?.steps ?? []).flatMap((s) => [`$ ${s.action === 'shell' ? (s.name ?? '') : `${String(s.action)} ${s.name ?? ''}`.trim()}`, ...(s.result ? [`  ${s.result}`] : [])]).slice(-40);
    return { ...base, kind: 'terminal', lines };
  }
  if (!e.view) return { gone: true };
  // A machine with a screen is watched as a stream; this call then carries only what happened on it (and the size), no picture.
  keep(e);
  if (!pic && (e.view.stream || e.view.live) && e.view.size) return { ...base, kind: 'browser', jpeg: '', width: e.view.size.width, height: e.view.size.height, url: '', stream: !!e.view.stream, live: !!e.view.live };
  const now = Date.now();
  if (!e.frame || now - e.frame.at > limits.frameMs) { keep(e); const p = e.view.screenshot(); e.frame = { at: now, p }; p.catch(() => { if (e.frame?.p === p) e.frame = null; }); }
  const s = await e.frame.p.catch(() => null);
  if (!s) return { gone: true };
  return { ...base, kind: 'browser', jpeg: s.jpeg.toString('base64'), width: e.view.size?.width ?? s.width, height: e.view.size?.height ?? s.height, url: s.url, stream: !!e.view.stream, live: !!e.view.live };
}
/** The live motion of a screen (up to 30 pictures a second) from the machine, for a viewer who may see it; it ends when `signal` is aborted. */
export async function streamOf(a: Actor, runId: string, signal: AbortSignal): Promise<Response> {
  const e = find(a, runId);
  if (!e.view?.stream) throw new AccountError('This screen has no live stream.');
  keep(e);
  return e.view.stream(signal);
}

// --- the live link (founder, 16 Nov 2026: "an actual live screen, so that taking over is smooth and fast") -----------------------------------------------------------------------------------------
// One link per screen to the machine, shared by everyone looking at it: pictures come in and go out to each viewer as they are made; a person's mouse, wheel and keys go the other way. A person who
// is not the driver, or who is not driving yet, has their input dropped; only clicks, keys and typed text are counted (never what was typed); the machine checks again that someone has taken over.
/** A viewer joins the screen's live link (opened if it is not yet). Returns what to call when they leave; the link closes when the last one has. */
export async function joinLive(a: Actor, runId: string, v: Viewer): Promise<() => void> {
  const e = find(a, runId);
  if (!e.view?.live) throw new AccountError('This screen has no live link.');
  e.viewers.add(v); keep(e);
  if (!e.link) {
    e.linking ??= (async () => {
      const l = await e.view!.live!();
      e.link = l;
      l.onFrame((jpeg) => { for (const x of e.viewers) if (!x.busy()) x.send(jpeg); });
      l.onClose(() => { if (e.link === l) e.link = undefined; for (const x of e.viewers) x.close(); e.viewers.clear(); });
    })().finally(() => { e.linking = undefined; });
  }
  try { await e.linking; } catch { e.viewers.delete(v); throw new AccountError('The live link could not be opened.'); }
  return () => { e.viewers.delete(v); if (!e.viewers.size) { const l = e.link; e.link = undefined; l?.close(); } };
}
/** A person's live input. Dropped unless they are the one driving and the helper's action has ended. */
export function liveInput(a: Actor, runId: string, raw: unknown): void {
  const e = mine(a, runId); if (!e || !visible(a, e)) return;
  const t = e.taken, m = cleanInput(raw);
  if (!t || t.by !== a.profileId || !t.paused || !e.link || !m) return;
  t.lastInput = Date.now(); keep(e);
  if (m.t === 'down' || m.t === 'text' || (m.t === 'key' && m.d === 'down')) t.inputs++; // a click, a key, some typing: counted, never what it was
  if (m.t === 'down') screenNote(a, runId, { by: 'person', kind: 'person', x: m.x, y: m.y, text: 'You clicked' });
  e.link.send(m);
}
