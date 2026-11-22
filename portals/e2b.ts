import type { Machine, MachineSession } from './runner.ts';
import { ensureSnapshot, warmSnapshot } from './snapshot.ts';

// The machine a job runs on in production: a fresh E2B sandbox with Chrome (evals/portal/remote.ts, template "escal-portal-trial"). One per job, destroyed afterwards. It is
// loaded only when a job starts, so a server without the E2B package or key still runs. The login is sent to the sandbox over HTTPS behind two tokens; the model key stays here.
// The browser machine as a helper uses it. `start` opens a site; `warm` opens a blank browser (before the helper has chosen a site), and the site is given later by `navigate`.
async function wrap(c: import('../evals/portal/remote.ts').RemoteComputer, t0: number): Promise<MachineSession> {
  return {
      extend: () => c.extend(),
      navigate: (site, login) => c.navigate(site, login),
      snapshot: () => c.snapshot(), act: (x) => c.act(x), readFile: (n) => c.readFile(n),
      view: { extend: () => c.extend(), ...(c.desktop && { live: () => c.live(), stream: (signal: AbortSignal) => c.stream(signal), size: { width: 1280, height: 800 } }), screenshot: () => c.screenshot(), input: (i) => c.input(i), takeover: (on) => c.takeover(on) },
      files: async () => (await c.state()).downloads.map((d) => ({ name: d.name, bytes: Buffer.from(d.base64 ?? '', 'base64') })),
      blocked: async () => (await c.state()).blocked,
      stop: () => c.kill(), seconds: () => (Date.now() - t0) / 1000,
  };
}
/** A blank browser from the snapshot (about 1 s), or null when there is none, it is stale, or E2B refuses (then the ordinary start is used). Makes the snapshot in the background when it is missing. */
async function fromSnapshot(): Promise<MachineSession | null> {
  const snap = warmSnapshot();
  if (!snap) { void ensureSnapshot(); return null; }
  try { const { RemoteComputer } = await import('../evals/portal/remote.ts'); const t0 = Date.now(); return await wrap(await RemoteComputer.fromSnapshot(snap), t0); } catch { return null; }
}
export const e2bMachine: Machine = {
  async start(site, login): Promise<MachineSession> {
    if (!process.env.E2B_API_KEY) throw new Error('E2B_API_KEY is not set, so no machine can be started.');
    const { RemoteComputer } = await import('../evals/portal/remote.ts');
    const t0 = Date.now();
    const quick = process.env.E2B_DESKTOP !== '0' ? await fromSnapshot() : null;
    if (quick) { await quick.navigate!(site, login); return quick; } // a booted browser, given this site

    // The desktop image (a screen that can be streamed) unless E2B_DESKTOP=0 asks for the older hidden-window machine.
    return wrap(await RemoteComputer.start({ site: site.url, extraOrigins: site.extraOrigins }, login, { desktop: process.env.E2B_DESKTOP !== '0' }), t0);
  },
  async warm(): Promise<MachineSession> {
    if (!process.env.E2B_API_KEY || process.env.E2B_DESKTOP === '0') throw new Error('No blank browser can be made here.');
    const { RemoteComputer } = await import('../evals/portal/remote.ts');
    const t0 = Date.now();
    return (await fromSnapshot()) ?? wrap(await RemoteComputer.start({ blank: true }, { username: '', password: '' }, { desktop: true }), t0);
  },
};
