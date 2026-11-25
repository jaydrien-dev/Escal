import { execFile } from 'node:child_process';
import { mkdtemp, readdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { checkJob, JobRefused, type LocalJob } from './policy.ts';

// The owner's side of the desktop connector (Session 31). It runs on the owner's computer (inside the desktop app), dials OUT to the server with one WebSocket and holds the rules the
// server cannot override: the folders (names mapped to paths only here), the coding agents it allows (names mapped to programs only here), and the owner's own "Do it" before ANYTHING runs.
// A coding agent works in a throwaway checkout of the folder, so the folder itself is never changed; what comes back is a diff for review. Nothing is merged, pushed or deployed.
const run = promisify(execFile);
export interface Outcome { status: 'done' | 'declined' | 'refused' | 'failed'; summary: string; change?: string; counts?: Record<string, number> }
export interface ConnectorOptions {
  url: string; key: string;
  folders: Record<string, string>;              // name -> absolute path, chosen by the owner on this computer
  agents?: Record<string, string[]>;            // allow-list: agent name -> [program, ...fixed args]; the brief is appended as the last argument
  approve: (job: LocalJob, path: string) => Promise<boolean>; // the owner's "Do it", shown with the brief and the folder
  exec?: (file: string, args: string[], o: { cwd: string; timeout: number }) => Promise<{ stdout: string }>; // replaceable in tests
}
export const DEFAULT_AGENTS: Record<string, string[]> = { claude: ['claude', '-p', '--permission-mode', 'acceptEdits'], codex: ['codex', 'exec', '--sandbox', 'workspace-write'] } // file edits only, inside the throwaway copy (Claude: acceptEdits does not allow shell commands); ponytail: codex flags not tried on a real install;
const CAP = 200_000;

/** Does one job. Never throws: every outcome, including a refusal, is an answer the server records. */
export async function handleJob(raw: unknown, o: Pick<ConnectorOptions, 'folders' | 'approve'> & { agents: Record<string, string[]>; exec: NonNullable<ConnectorOptions['exec']> }): Promise<{ id: string } & Outcome> {
  const id = String((raw as { id?: unknown })?.id ?? '');
  try {
    const job = checkJob(raw);
    const path = Object.hasOwn(o.folders, job.folder) ? o.folders[job.folder] : undefined;
    if (!path) return { id, status: 'refused', summary: 'That folder is not one you chose on this computer.' };
    if (job.kind === 'agent' && !Object.hasOwn(o.agents, job.agent!)) return { id, status: 'refused', summary: 'That coding agent is not on this computer\'s allowed list.' };
    if (!(await o.approve(job, path))) return { id, status: 'declined', summary: 'You said no on this computer, so nothing ran.' };
    return { id, ...(job.kind === 'list_folder' ? await listFolder(path) : await runAgent(job, path, o.agents[job.agent!], o.exec)) };
  } catch (e) {
    return { id, status: e instanceof JobRefused ? 'refused' : 'failed', summary: e instanceof Error ? e.message.slice(0, 500) : 'It did not finish.' };
  }
}

// Names only, one level, no contents.
async function listFolder(path: string): Promise<Outcome> {
  const names = await readdir(await realpath(path), { withFileTypes: true });
  const folders = names.filter((d) => d.isDirectory()).length;
  return { status: 'done', summary: names.slice(0, 200).map((d) => d.name + (d.isDirectory() ? '/' : '')).join('\n') || '(empty)', counts: { files: names.length - folders, folders } };
}

async function runAgent(job: LocalJob, path: string, prog: string[], exec: NonNullable<ConnectorOptions['exec']>): Promise<Outcome> {
  const git = (cwd: string, ...args: string[]) => exec('git', args, { cwd, timeout: 60_000 });
  if (!(await stat(join(path, '.git')).catch(() => null))) return { status: 'refused', summary: 'The folder must be a git project, so the change can be reviewed.' };
  const work = join(await mkdtemp(join(tmpdir(), 'escal-job-')), 'work'), t0 = Date.now();
  await git(path, 'worktree', 'add', '--detach', work, 'HEAD');
  try {
    let said = '';
    try { said = (await exec(prog[0], [...prog.slice(1), job.brief], { cwd: work, timeout: job.minutes * 60_000 })).stdout; }
    catch (e) { return { status: 'failed', summary: `The agent stopped: ${(e as Error).message.slice(0, 300)}`, counts: { minutes: Math.ceil((Date.now() - t0) / 60_000) } }; }
    await git(work, 'add', '-A');
    const files = (await git(work, 'diff', '--cached', '--name-only')).stdout.split('\n').filter(Boolean).length;
    const change = (await git(work, 'diff', '--cached')).stdout.slice(0, CAP);
    return { status: 'done', summary: (said.trim().slice(-2000) || 'The agent finished.') + (files ? '' : '\n(It changed no files.)'), change, counts: { files, minutes: Math.max(1, Math.ceil((Date.now() - t0) / 60_000)) } };
  } finally { await git(path, 'worktree', 'remove', '--force', work).catch(() => undefined); }
}

/** Connects out and keeps trying. Returns a stop function. */
export function runConnector(opts: ConnectorOptions & { onState?: (s: 'connected' | 'disconnected') => void }): () => void {
  const agents = opts.agents ?? DEFAULT_AGENTS, exec = opts.exec ?? ((f, a, x) => run(f, a, x));
  let ws: WebSocket | undefined, stopped = false, wait = 1000;
  const open = () => {
    ws = new WebSocket(opts.url, { headers: { authorization: `Bearer ${opts.key}` } });
    ws.on('open', () => { wait = 1000; opts.onState?.('connected'); ws!.send(JSON.stringify({ type: 'hello', folders: Object.keys(opts.folders), agents: Object.keys(agents) })); });
    ws.on('message', (data) => {
      let m: { type?: string }; try { m = JSON.parse(String(data)); } catch { return; }
      if (m.type !== 'job') return;
      void handleJob(m, { folders: opts.folders, agents, approve: opts.approve, exec }).then((r) => { console.log(`connector: job ${r.id.slice(0, 8)} ${r.status}`); ws?.send(JSON.stringify({ type: 'result', ...r })); });
    });
    ws.on('close', (code) => { opts.onState?.('disconnected'); if (!stopped && code !== 4001) setTimeout(open, (wait = Math.min(wait * 2, 30_000))); }); // 4001: the key was replaced, stop asking
    ws.on('error', () => undefined);
  };
  open();
  return () => { stopped = true; ws?.close(); };
}
