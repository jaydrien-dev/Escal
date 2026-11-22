import { randomBytes } from 'node:crypto';
import { Sandbox } from 'e2b';
import type { Computer } from './agent.ts';
import type { Action, Creds, Snap } from './browser.ts';
import type { PortalState, Variant } from './portal.ts';
import type { LiveLink } from './live.ts';
import { DESKTOP_TEMPLATE, SCREEN_SIZE, TEMPLATE } from './template.ts';

// The client side of the sandbox computer (E2B trial, 13 Nov 2026): starts a fresh sandbox from the template, starts the computer server in it with a secret token,
// and talks to it over HTTPS. The agent loop, and the model key, stay on this side. One sandbox per job, destroyed afterwards.
export interface RemoteState { blocked: string[]; allowedReads?: string[]; personPosts?: string[]; downloads: { name: string; content: string; base64?: string }[]; form: Record<string, string>; portal: PortalState; dialogs?: string[]; scenario?: { log: string[]; hits: Record<string, number> } | null }
/** A machine lives 15 minutes from its last sign of use, up to 60 minutes in all (the free plan's ceiling). Work, watching and driving each renew it; a machine that goes quiet dies on its own. */
export const LIFE_MS = 15 * 60_000, MAX_LIFE_MS = 60 * 60_000;
export interface Timings { createMs: number; readyMs: number; openMs: number }

export class RemoteComputer implements Computer {
  /** The machine has a screen that can be streamed (the desktop image). */
  desktop = false;
  private constructor(readonly sbx: Sandbox, readonly base: string, public token: string, readonly timings: Timings, private born: number, readonly logs: string[] = []) {}

  static async start(variant: Variant | { site: string; extraOrigins?: string[] } | { scenario: string } | { blank: true }, creds: Creds, o: { network?: { allowInternetAccess?: boolean }; desktop?: boolean } = {}): Promise<RemoteComputer> {
    const t0 = Date.now();
    const sbx = await Sandbox.create(o.desktop ? DESKTOP_TEMPLATE : TEMPLATE, { timeoutMs: LIFE_MS, ...(o.network?.allowInternetAccess === false && { allowInternetAccess: false }) });
    const createMs = Date.now() - t0, token = randomBytes(24).toString('hex');
    const logs: string[] = [];
    // The desktop image: start the screen first, and wait until it exists, so Chrome opens on it as a real window.
    if (o.desktop) {
      await sbx.commands.run(`Xvfb :99 -screen 0 ${SCREEN_SIZE}x24 -nolisten tcp > /tmp/xvfb.log 2>&1`, { background: true });
      await sbx.commands.run('for i in $(seq 1 100); do [ -S /tmp/.X11-unix/X99 ] && exit 0; sleep 0.1; done; exit 1', { timeoutMs: 15_000 });
      await sbx.commands.run('openbox > /tmp/openbox.log 2>&1', { background: true, envs: { DISPLAY: ':99' } }); // a plain window manager: without one Chrome cannot go full screen (its tabs and address bar would show)
    }
    await sbx.commands.run(o.desktop ? 'cd /app && node computer.mjs > /tmp/computer.log 2>&1' : 'cd /app && node --experimental-transform-types --no-warnings computer.ts > /tmp/computer.log 2>&1', { background: true, envs: { COMPUTER_TOKEN: token, COMPUTER_PORT: '8080', ...(o.desktop && { DISPLAY: ':99', COMPUTER_SCREEN: SCREEN_SIZE }) }, onStdout: (d) => { logs.push(d); }, onStderr: (d) => { logs.push(d); } });
    const base = `https://${sbx.getHost(8080)}`;
    const c = new RemoteComputer(sbx, base, token, { createMs, readyMs: 0, openMs: 0 }, t0, logs);
    c.desktop = !!o.desktop;
    // E2B itself refuses traffic to a sandbox's address unless it carries the sandbox's own access token: a second lock in front of ours.
    const t1 = Date.now();
    for (let i = 0; i < 60; i++) { const r = await fetch(`${base}/state`, { headers: c.headers() }).catch(() => null); if (r && (r.status === 409 || r.status === 200)) break; await new Promise((ok) => setTimeout(ok, 250)); }
    c.timings.readyMs = Date.now() - t1;
    const t2 = Date.now();
    // A sandbox that has just been created from a freshly built template can answer one 502 while Chrome warms up: try again, a few times.
    for (let i = 0; ; i++) { try { await c.call('POST', '/open', typeof variant === 'string' ? { variant, creds } : { ...variant, creds }); break; } catch (e) { if (i >= 2 || !/ 502/.test(String(e))) throw e; await new Promise((ok) => setTimeout(ok, 1500)); } }
    c.timings.openMs = Date.now() - t2;
    return c;
  }

  /** A machine from a snapshot of a booted browser (portals/snapshot.ts): about a second, Chrome already open and blank. Its server is given a fresh token at once; the one the snapshot carried is then useless. */
  static async fromSnapshot(snap: { id: string; token: string }): Promise<RemoteComputer> {
    const t0 = Date.now();
    const sbx = await Sandbox.create(snap.id, { timeoutMs: LIFE_MS });
    const createMs = Date.now() - t0, fresh = randomBytes(24).toString('hex');
    const c = new RemoteComputer(sbx, `https://${sbx.getHost(8080)}`, snap.token, { createMs, readyMs: 0, openMs: 0 }, t0);
    c.desktop = true;
    const t1 = Date.now();
    // The first request to a machine that has just come back from a snapshot can hang for ten seconds on a connection that never completes; giving up after a second and asking again on a new connection
    // gets an answer in about three. A request we gave up on may still have arrived and changed the token, so after a failure we ask with the NEW token too (otherwise every retry is refused with 401).
    for (let i = 0; ; i++) {
      try { c.token = snap.token; await c.call('POST', '/rekey', { token: fresh }, 1_000); break; }
      catch (e) {
        c.token = fresh;
        try { await c.call('GET', '/display', undefined, 1_000); break; } catch { c.token = snap.token; }
        if (i >= 30) { await sbx.kill().catch(() => undefined); throw e; }
        await new Promise((ok) => setTimeout(ok, 100));
      }
    }
    c.token = fresh; c.timings.readyMs = Date.now() - t1;
    // Chrome's drawing can stall after a restore: a Chrome started now has never been frozen. About 1.5 s, because everything else is warm.
    const t2 = Date.now(); await c.reopen(); c.timings.openMs = Date.now() - t2;
    return c;
  }

  /** The two locks: E2B's access token for the sandbox's address, and the computer's own token. */
  headers(withComputerToken = true): Record<string, string> { return { ...(this.sbx.trafficAccessToken ? { 'e2b-traffic-access-token': this.sbx.trafficAccessToken } : {}), ...(withComputerToken ? { 'x-token': this.token } : {}) }; }

  async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 90_000): Promise<T> {
    // A call that never answers must not hang a job for minutes; a read (GET) that fails on the network is tried once more.
    const go = () => fetch(`${this.base}${path}`, { method, headers: { ...this.headers(), 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs), ...(body !== undefined && { body: JSON.stringify(body) }) });
    const r = await go().catch((e) => { if (method === 'GET') return go(); throw e; });
    const j = await r.json() as T & { error?: string };
    if (!r.ok) throw new Error(`computer: ${r.status} ${(j as { error?: string }).error ?? ''}`);
    return j;
  }
  snapshot() { return this.call<Snap>('GET', '/snapshot'); }
  async act(a: Action) { return (await this.call<{ result: string }>('POST', '/act', a)).result; }
  state() { return this.call<RemoteState>('GET', '/state'); }
  /** A person looks at the page, and drives it. */
  async screenshot() { const r = await this.call<{ jpeg: string; width: number; height: number; url: string }>('GET', '/screenshot'); return { ...r, jpeg: Buffer.from(r.jpeg, 'base64') }; }
  input(i: import('./browser.ts').ViewInput) { return this.call<{ ok: true }>('POST', '/input', i).then(() => undefined); }
  /** The screen as motion JPEG (multipart), up to 30 pictures a second; it ends when `signal` is aborted. Desktop image only. */
  stream(signal: AbortSignal) { return fetch(`${this.base}/stream`, { headers: this.headers(), signal }); }
  /** The same machine for another site (the helper's next job on a site): no new machine, no new Chrome. */
  navigate(site: { url: string; extraOrigins?: string[] }, creds: Creds) { return this.call<{ ok: true }>('POST', '/navigate', { site: site.url, extraOrigins: site.extraOrigins ?? [], creds }).then(() => undefined); }
  /** The live link to the machine's screen: pictures in as they are made, a person's input out (see evals/portal/live.ts). */
  async live(): Promise<LiveLink> {
    const { default: WS } = await import('ws');
    const ws = new WS(`${this.base.replace(/^http/, 'ws')}/live`, { headers: this.headers() });
    await new Promise<void>((ok, bad) => { const t = setTimeout(() => { ws.terminate(); bad(new Error('The live link did not open.')); }, 8_000); ws.once('open', () => { clearTimeout(t); ok(); }); ws.once('error', (e) => { clearTimeout(t); bad(e); }); });
    const frames: ((j: Buffer) => void)[] = [], closes: (() => void)[] = [];
    ws.on('message', (d, bin) => { if (bin) { const b = Buffer.isBuffer(d) ? d : Buffer.from(d as ArrayBuffer); for (const f of frames) f(b); } });
    ws.on('close', () => { for (const f of closes) f(); }); ws.on('error', () => undefined);
    return { onFrame: (cb) => void frames.push(cb), onClose: (cb) => void closes.push(cb), send: (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }, close: () => { try { ws.close(); } catch { /* closed */ } } };
  }
  /** Chrome started again, blank, on the machine's screen (see /reopen in the machine's server). */
  reopen() { return this.call<{ ok: true }>('POST', '/reopen', {}).then(() => undefined); }
  takeover(on: boolean) { return this.call<{ on: boolean }>('POST', '/takeover', { on }).then(() => undefined); }
  /** A file the sandbox downloaded, fetched back so the platform (outside) can read it. */
  async readFile(name?: string): Promise<{ name: string; bytes: Buffer } | null> {
    const list = (await this.state()).downloads, d = name ? [...list].reverse().find((x) => x.name === name) : list.at(-1);
    return d ? { name: d.name, bytes: Buffer.from(d.base64 ?? '', 'base64') } : null;
  }
  /** Something is happening on this machine (a step, a viewer, a person driving): it lives another 15 minutes, never past 60 in all. */
  async extend(): Promise<void> {
    const left = MAX_LIFE_MS - (Date.now() - this.born);
    if (left > 0) await this.sbx.setTimeout(Math.min(LIFE_MS, left)).catch(() => undefined);
  }
  /** Seconds the sandbox has been alive, for what it costs. */
  get aliveSeconds() { return (Date.now() - this.born) / 1000; }
  async kill() { await this.sbx.kill().catch(() => undefined); }
}
