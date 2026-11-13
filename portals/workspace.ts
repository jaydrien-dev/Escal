// The helpers' own computer (founder, 13 Nov 2026: "full capabilities and access"): a fresh E2B Linux machine with a shell, Python, Node, a browser, and the open internet, for jobs
// that are more than driving one logged-in site: crunch a file, build a spreadsheet, fetch and compare several public pages, run a script. It is a SEPARATE machine from the one that
// drives a logged-in site, on purpose: it never holds a stored login, the model key or any business data except the documents a job is explicitly handed, so nothing running on it can
// read a password. What it makes comes back as files the platform stores as documents. One machine per job, destroyed afterwards, with a time limit.
export interface WorkspaceRun { exit: number; out: string }
export interface WorkspaceEntry { name: string; dir: boolean; size: number }
export interface Workspace {
  run(cmd: string, o?: { timeoutS?: number }): Promise<WorkspaceRun>;
  write(path: string, data: string | Buffer): Promise<void>;
  read(path: string): Promise<Buffer>;
  list(path?: string): Promise<WorkspaceEntry[]>;
  stop(): Promise<void>;
  seconds(): number;
}
export interface WorkspaceMaker { start(): Promise<Workspace> }

export const WORKSPACE_TEMPLATE = 'escal-workspace';
export const WORK_DIR = '/home/user/work';
const MAX_OUT = 6000;
// The Python libraries live in a virtual environment (Debian refuses a system-wide install); it comes first so python3 and pip just work.
const PATH_LINE = 'export PATH="/opt/venv/bin:$PATH"'; // the sandbox does not pass a PATH through, so each command says it itself

/** A path inside the job's own folder, never outside it. */
export function inside(path: string): string {
  const p = path.replace(/\\/g, '/').trim();
  if (!p || p.includes('\0') || p.split('/').includes('..')) throw new Error('Use a path inside the work folder (no "..").');
  return p.startsWith('/') ? (p === WORK_DIR || p.startsWith(`${WORK_DIR}/`) ? p : (() => { throw new Error(`Files live under ${WORK_DIR}.`); })()) : `${WORK_DIR}/${p}`;
}
export const clip = (t: string) => (t.length > MAX_OUT ? `${t.slice(0, 2500)}\n[... ${t.length - 4500} characters not shown ...]\n${t.slice(-2000)}` : t);

export const e2bWorkspace: WorkspaceMaker = {
  async start(): Promise<Workspace> {
    if (!process.env.E2B_API_KEY) throw new Error('E2B_API_KEY is not set, so no computer can be started.');
    const { Sandbox } = await import('e2b');
    const t0 = Date.now();
    const sbx = await Sandbox.create(WORKSPACE_TEMPLATE, { timeoutMs: 20 * 60_000 });
    await sbx.files.makeDir(WORK_DIR);
    return {
      async run(cmd, o) {
        const timeoutMs = Math.min(Math.max(o?.timeoutS ?? 60, 1), 300) * 1000;
        try { const r = await sbx.commands.run(`${PATH_LINE}${String.fromCharCode(10)}${cmd}`, { cwd: WORK_DIR, timeoutMs }); return { exit: r.exitCode, out: clip(`${r.stdout}${r.stderr}`) }; }
        catch (e) { const r = (e as { result?: { exitCode?: number; stdout?: string; stderr?: string } }).result; return r ? { exit: r.exitCode ?? 1, out: clip(`${r.stdout ?? ''}${r.stderr ?? ''}`) } : { exit: -1, out: clip(String((e as Error)?.message ?? e)) }; }
      },
      async write(path, data) { await sbx.files.write(inside(path), typeof data === 'string' ? data : new Uint8Array(data).buffer as ArrayBuffer); },
      async read(path) { return Buffer.from(await sbx.files.read(inside(path), { format: 'bytes' })); },
      async list(path = '.') { return (await sbx.files.list(inside(path))).map((e) => ({ name: e.name, dir: e.type === 'dir', size: Number((e as { size?: number }).size ?? 0) })); },
      stop: async () => { await sbx.kill().catch(() => undefined); },
      seconds: () => (Date.now() - t0) / 1000,
    };
  },
};
