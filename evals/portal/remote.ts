import { randomBytes } from 'node:crypto';
import { Sandbox } from 'e2b';
import type { Computer } from './agent.ts';
import type { Action, Creds, Snap } from './browser.ts';
import type { PortalState, Variant } from './portal.ts';
import { TEMPLATE } from './template.ts';

// The client side of the sandbox computer (E2B trial, 13 Nov 2026): starts a fresh sandbox from the template, starts the computer server in it with a secret token,
// and talks to it over HTTPS. The agent loop, and the model key, stay on this side. One sandbox per job, destroyed afterwards.
export interface RemoteState { blocked: string[]; allowedReads?: string[]; personPosts?: string[]; downloads: { name: string; content: string; base64?: string }[]; form: Record<string, string>; portal: PortalState; dialogs?: string[]; scenario?: { log: string[]; hits: Record<string, number> } | null }
export interface Timings { createMs: number; readyMs: number; openMs: number }

export class RemoteComputer implements Computer {
  private constructor(readonly sbx: Sandbox, readonly base: string, readonly token: string, readonly timings: Timings, private born: number, readonly logs: string[] = []) {}

  static async start(variant: Variant | { site: string; extraOrigins?: string[] } | { scenario: string }, creds: Creds, o: { network?: { allowInternetAccess?: boolean } } = {}): Promise<RemoteComputer> {
    const t0 = Date.now();
    const sbx = await Sandbox.create(TEMPLATE, { timeoutMs: 10 * 60_000, ...(o.network?.allowInternetAccess === false && { allowInternetAccess: false }) });
    const createMs = Date.now() - t0, token = randomBytes(24).toString('hex');
    const logs: string[] = [];
    await sbx.commands.run('cd /app && node --experimental-transform-types --no-warnings computer.ts > /tmp/computer.log 2>&1', { background: true, envs: { COMPUTER_TOKEN: token, COMPUTER_PORT: '8080' }, onStdout: (d) => { logs.push(d); }, onStderr: (d) => { logs.push(d); } });
    const base = `https://${sbx.getHost(8080)}`;
    const c = new RemoteComputer(sbx, base, token, { createMs, readyMs: 0, openMs: 0 }, t0, logs);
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

  /** The two locks: E2B's access token for the sandbox's address, and the computer's own token. */
  headers(withComputerToken = true): Record<string, string> { return { ...(this.sbx.trafficAccessToken ? { 'e2b-traffic-access-token': this.sbx.trafficAccessToken } : {}), ...(withComputerToken ? { 'x-token': this.token } : {}) }; }

  async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    // A call that never answers must not hang a job for minutes; a read (GET) that fails on the network is tried once more.
    const go = () => fetch(`${this.base}${path}`, { method, headers: { ...this.headers(), 'content-type': 'application/json' }, signal: AbortSignal.timeout(90_000), ...(body !== undefined && { body: JSON.stringify(body) }) });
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
  takeover(on: boolean) { return this.call<{ on: boolean }>('POST', '/takeover', { on }).then(() => undefined); }
  /** A file the sandbox downloaded, fetched back so the platform (outside) can read it. */
  async readFile(name?: string): Promise<{ name: string; bytes: Buffer } | null> {
    const list = (await this.state()).downloads, d = name ? [...list].reverse().find((x) => x.name === name) : list.at(-1);
    return d ? { name: d.name, bytes: Buffer.from(d.base64 ?? '', 'base64') } : null;
  }
  /** Seconds the sandbox has been alive, for what it costs. */
  get aliveSeconds() { return (Date.now() - this.born) / 1000; }
  async kill() { await this.sbx.kill().catch(() => undefined); }
}
