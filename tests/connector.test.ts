import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { acceptConnector, newConnectorKey, sendLocalJob, computerOf } from '../connector/hub.ts';
import { runConnector } from '../connector/client.ts';
import { checkJob } from '../connector/policy.ts';
import { appDb, org } from './helpers.ts';

const stops: (() => void)[] = []; let srv: Server | undefined;
afterEach(() => { stops.splice(0).forEach((s) => s()); srv?.close(); srv?.closeAllConnections(); });
const until = async (f: () => unknown) => { for (let i = 0; i < 100 && !(await f()); i++) await new Promise((r) => setTimeout(r, 50)); };

async function setup() {
  const db = await appDb();
  srv = createServer(); srv.on('upgrade', (req, sock, head) => acceptConnector(db, req, sock, head));
  await new Promise<void>((ok) => srv!.listen(0, '127.0.0.1', ok));
  const url = `ws://127.0.0.1:${(srv.address() as { port: number }).port}/connector`;
  return { db, url };
}
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'escal-t-')); writeFileSync(join(d, 'a.txt'), 'x'); return d; };

test('typed jobs: the policy refuses anything that is not a known kind, agent, folder name or time limit', () => {
  const ok = { id: 'j', kind: 'agent', agent: 'claude', folder: 'app', brief: 'do it', minutes: 5 };
  expect(checkJob(ok).agent).toBe('claude');
  for (const bad of [{ ...ok, agent: 'rm -rf' }, { ...ok, folder: '../etc' }, { ...ok, folder: 'C:\\x' }, { ...ok, minutes: 999 }, { ...ok, brief: '' }, { ...ok, kind: 'shell' }]) expect(() => checkJob(bad)).toThrow();
});

test('no computer connected: told plainly; connected: the owner must say yes, a no runs nothing, and only counts are audited', async () => {
  const { db, url } = await setup(); const { actor: a } = await org(db);
  await expect(sendLocalJob(a, { kind: 'list_folder', folder: 'app' })).rejects.toThrow(/No computer of yours is connected/);
  const key = await newConnectorKey(a);
  let answer = false; const asked: string[] = [];
  stops.push(runConnector({ url, key, folders: { app: folder() }, approve: async (j) => { asked.push(j.folder); return answer; } }));
  await until(() => computerOf(a.dal.tenantId)?.folders.length);
  await expect(sendLocalJob(a, { kind: 'list_folder', folder: 'elsewhere' })).rejects.toThrow(/no folder with that name/);
  await expect(sendLocalJob(a, { kind: 'agent', agent: 'codex', folder: 'app', brief: 'x', minutes: 1 })).resolves.toBeTruthy(); // codex is on the computer's list
  const id1 = await sendLocalJob(a, { kind: 'list_folder', folder: 'app' });
  await until(async () => (await a.dal.find<{ status: string }>('local_jobs', { id: id1 }))[0].status !== 'sent');
  expect((await a.dal.find<{ status: string }>('local_jobs', { id: id1 }))[0].status).toBe('declined'); // no "Do it" on the computer, nothing ran
  answer = true;
  const id2 = await sendLocalJob(a, { kind: 'list_folder', folder: 'app' });
  await until(async () => (await a.dal.find<{ status: string }>('local_jobs', { id: id2 }))[0].status !== 'sent');
  const done = (await a.dal.find<{ status: string; summary: string; counts: { files: number } }>('local_jobs', { id: id2 }))[0];
  expect(done.status).toBe('done'); expect(done.summary).toContain('a.txt'); expect(done.counts.files).toBe(1);
  const audit = await a.dal.find<{ action: string; after: Record<string, unknown> }>('audit_log');
  expect(audit.some((e) => e.action === 'local.job_refused')).toBe(true);
  expect(JSON.stringify(audit.filter((e) => e.action === 'local.job_done'))).not.toContain('a.txt'); // counts, never names or code
});

test('an agent job runs only with a yes, returns a diff for review, and a refused agent is refused on the computer too', async () => {
  const { db, url } = await setup(); const { actor: a } = await org(db);
  const key = await newConnectorKey(a), calls: string[][] = [];
  const dir = folder(); writeFileSync(join(dir, '.git'), '');
  const exec = async (f: string, args: string[]) => { calls.push([f, ...args]); return { stdout: f === 'git' && args[0] === 'diff' ? (args.includes('--name-only') ? 'a.txt\n' : '+new line\n') : 'did it' }; };
  stops.push(runConnector({ url, key, folders: { app: dir }, agents: { claude: ['claude', '-p'] }, approve: async () => true, exec }));
  await until(() => computerOf(a.dal.tenantId)?.agents.length);
  await expect(sendLocalJob(a, { kind: 'agent', agent: 'codex', folder: 'app', brief: 'x' })).rejects.toThrow(/not set up on your computer/); // server asks the computer's own list
  const id = await sendLocalJob(a, { kind: 'agent', agent: 'claude', folder: 'app', brief: 'add a thing', minutes: 2 });
  await until(async () => (await a.dal.find<{ status: string }>('local_jobs', { id }))[0].status !== 'sent');
  const j = (await a.dal.find<{ status: string; change: string; counts: { files: number } }>('local_jobs', { id }))[0];
  expect(j.status).toBe('done'); expect(j.change).toContain('+new line'); expect(j.counts.files).toBe(1);
  expect(calls.some((c) => c[0] === 'claude' && c.at(-1) === 'add a thing')).toBe(true);
  expect(calls.some((c) => c[0] === 'git' && (c.includes('push') || c.includes('merge') || c.includes('commit')))).toBe(false); // never merged, pushed or committed
});

test("another business's computer never gets this business's job, and a replaced key stops the old computer", async () => {
  const { db, url } = await setup(); const A = (await org(db, 'a@x.test')).actor, B = (await org(db, 'b@x.test')).actor;
  const seen: string[] = [];
  stops.push(runConnector({ url, key: await newConnectorKey(B), folders: { app: folder() }, approve: async (j) => { seen.push(j.id); return true; } }));
  await until(() => computerOf(B.dal.tenantId));
  await expect(sendLocalJob(A, { kind: 'list_folder', folder: 'app' })).rejects.toThrow(/No computer of yours is connected/); // A has none; B's is not used
  expect(seen).toEqual([]);
  const old = await newConnectorKey(B); await newConnectorKey(B); // the first key is now revoked
  stops.push(runConnector({ url, key: old, folders: { app: folder() }, approve: async () => true }));
  await new Promise((r) => setTimeout(r, 300));
  expect(computerOf(B.dal.tenantId)).toBeNull(); // the first computer was let go and the revoked key is not let in
});

test('a helper can only ASK: no computer says so plainly, a connected one gets a job that waits for the owner, and a helper job is audited as the helper', async () => {
  const { askOwnerComputerTool } = await import('../agents/local-tools.ts');
  const { db, url } = await setup(); const { actor: a } = await org(db);
  const ctx = { a, task: { agent: 'marketing' } } as never;
  expect(await askOwnerComputerTool.run({ kind: 'list_folder', folder: 'app' }, ctx)).toMatch(/Not asked.*No computer of yours is connected/);
  let asked = 0;
  stops.push(runConnector({ url, key: await newConnectorKey(a), folders: { app: folder() }, approve: async () => { asked++; return false; } }));
  await until(() => computerOf(a.dal.tenantId)?.folders.length);
  expect(await askOwnerComputerTool.run({ kind: 'list_folder', folder: 'app' }, ctx)).toMatch(/Sent\. A dialog now appears/);
  expect(await askOwnerComputerTool.run({ kind: 'agent', agent: 'rm', folder: 'app', brief: 'x' }, ctx)).toMatch(/Not asked/);
  await until(() => asked);
  expect(asked).toBe(1); // the computer asked its owner; nothing ran
  const sent = (await a.dal.find<{ action: string; after: { by: string } }>('audit_log')).find((e) => e.action === 'local.job_sent');
  expect(sent?.after.by).toBe('agent:marketing');
});

test('the same request is not sent twice while the first still waits for the owner', async () => {
  const { db, url } = await setup(); const { actor: a } = await org(db);
  stops.push(runConnector({ url, key: await newConnectorKey(a), folders: { app: folder() }, approve: () => new Promise(() => undefined) })); // the owner has not answered
  await until(() => computerOf(a.dal.tenantId)?.folders.length);
  await sendLocalJob(a, { kind: 'list_folder', folder: 'app' });
  await expect(sendLocalJob(a, { kind: 'list_folder', folder: 'app' })).rejects.toThrow(/already waiting/);
  await expect(sendLocalJob(a, { kind: 'agent', agent: 'claude', folder: 'app', brief: 'something else' })).resolves.toBeTruthy(); // a different request is fine
});
