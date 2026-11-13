import type { Machine, MachineSession } from './runner.ts';

// The machine a job runs on in production: a fresh E2B sandbox with Chrome (evals/portal/remote.ts, template "escal-portal-trial"). One per job, destroyed afterwards. It is
// loaded only when a job starts, so a server without the E2B package or key still runs. The login is sent to the sandbox over HTTPS behind two tokens; the model key stays here.
export const e2bMachine: Machine = {
  async start(site, login): Promise<MachineSession> {
    if (!process.env.E2B_API_KEY) throw new Error('E2B_API_KEY is not set, so no machine can be started.');
    const { RemoteComputer } = await import('../evals/portal/remote.ts');
    const t0 = Date.now();
    const c = await RemoteComputer.start({ site: site.url, extraOrigins: site.extraOrigins }, login);
    return {
      snapshot: () => c.snapshot(), act: (x) => c.act(x), readFile: (n) => c.readFile(n),
      view: { screenshot: () => c.screenshot(), input: (i) => c.input(i), takeover: (on) => c.takeover(on) },
      files: async () => (await c.state()).downloads.map((d) => ({ name: d.name, bytes: Buffer.from(d.base64 ?? '', 'base64') })),
      blocked: async () => (await c.state()).blocked,
      stop: () => c.kill(), seconds: () => (Date.now() - t0) / 1000,
    };
  },
};
