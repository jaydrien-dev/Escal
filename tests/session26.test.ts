import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import type { ModelTurn } from '../agents/llm.ts';
import { rollbackRun } from '../agents/runs.ts';
import { deadLetters, runQueued, retryOrFail, type TeamDeps } from '../agents/team.ts';
import { alertsFor } from '../agents/loops.ts';
import { approve, createApproval } from '../approvals/approvals.ts';
import { setAlertEmail } from '../config/usage.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { businessCosts } from '../ops/costs.ts';
import { registerDeadJobAlert } from '../ops/deadjob.ts';
import { openPostgres } from '../ops/postgres.ts';
import { TenantDal } from '../tenancy/dal.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplined, org } from './helpers.ts';

// Session 26, second round: where a failed job is reported, rolling a run back, what a business costs, and a worker in another process on the same database.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });
const report = (summary: string): ModelTurn => disciplined({ content: '', toolCalls: [{ id: 'c1', name: 'report', args: { summary } }] }, []);
const job = (admin: { profileId: string; dal: TenantDal }, extra: object = {}) => { const id = randomUUID(); return admin.dal.insert('agent_tasks', { id, agent: 'research', goal: 'Compare the two suppliers', created_by: admin.profileId, ...extra }).then(() => id); };
const GOAL = 'Compare the two suppliers';

test('a job given up tells everyone in the bell once, and mails only the address an admin set', async () => {
  const db = await appDb(), o = await org(db), admin = o.actor;
  await addMember(db, admin, 'e@x.test', 'employee');
  const sent: { to: string; subject: string; text: string }[] = [];
  registerDeadJobAlert({ async send(m) { sent.push(m); } }, 'https://app.test');
  await expect(setAlertEmail(admin, 'not an email')).rejects.toThrow();
  const id = await job(admin, { attempts: 2 });
  await retryOrFail(admin.dal, { id, agent: 'research', parent_id: null, attempts: 2, goal: GOAL }, 'the model could not be reached');
  expect(sent).toHaveLength(0); // no address set yet
  expect((await alertsFor(admin)).filter((x) => x.key === `job:${id}`)).toHaveLength(1);
  await setAlertEmail(admin, 'owner@x.test');
  const id2 = await job(admin, { attempts: 2 });
  await retryOrFail(admin.dal, { id: id2, agent: 'research', parent_id: null, attempts: 2, goal: GOAL }, 'the model could not be reached');
  expect(sent).toHaveLength(1);
  expect(sent[0].to).toBe('owner@x.test');
  expect(sent[0].text).toContain(GOAL);
  expect(sent[0].text).not.toMatch(/model could not/); // title only, no detail
});

test('rolling back a run withdraws what is still waiting from it, not what was decided, and only once, only by an admin', async () => {
  const db = await appDb(), o = await org(db), admin = o.actor;
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const card = (n: string) => createApproval(admin.dal, { step: 'x', createdBy: 'agent:research', proposal: { change: n, before: null, after: { text: n }, source: { type: 'agent_task', ref: 'agent_task:1', link: '/' }, confidence: { score: 0.5, reason: 'test' }, suggested_action: 'approve' } });
  const waiting = await card('waiting'), decided = await card('decided');
  await approve(admin, decided);
  for (const ap of [waiting, decided]) await admin.dal.insert('agent_outputs', { id: randomUUID(), agent: 'research', kind: 'x', content: {}, model_version: 'm', prompt_version: 'p', approval_id: ap, created_by: admin.profileId });
  const id = await job(admin, { status: 'done', started_at: new Date(Date.now() - 60_000).toISOString(), finished_at: new Date(Date.now() + 60_000).toISOString() });
  await expect(rollbackRun(await authenticate(db, e.token), id)).rejects.toThrow();
  expect(await rollbackRun(admin, id)).toEqual({ withdrawn: 1 });
  const status = async (ap: string) => (await admin.dal.find<{ status: string }>('approvals', { id: ap }))[0].status;
  expect(await status(waiting)).toBe('rejected');
  expect(await status(decided)).toBe('approved');
  await expect(rollbackRun(admin, id)).rejects.toThrow('already');
});

test('costs: counts always, money only with a rate, revenue only from payments the team marked, never mixed across currencies', async () => {
  const db = await appDb(), o = await org(db), admin = o.actor;
  await job(admin, { status: 'done', model_calls: 10 });
  await job(admin, { status: 'failed', model_calls: 4 });
  const cid = randomUUID();
  await admin.dal.insert('counterparties', { id: cid, type: 'client', name: 'A', stage: 'x' });
  await admin.dal.insert('client_payments', { id: randomUUID(), counterparty_id: cid, amount: 100, currency: 'MYR', status: 'received', marked_by: admin.profileId });
  await admin.dal.insert('client_payments', { id: randomUUID(), counterparty_id: cid, amount: 50, currency: 'USD', status: 'not_received', marked_by: admin.profileId });
  const [bare] = await businessCosts(db);
  expect(bare).toMatchObject({ calls: 14, failedCalls: 4, cost: null, revenue: { MYR: 100 }, payments: 1 });
  const [priced] = await businessCosts(db, 30, new Date(), { call: 0.5 });
  expect(priced.cost).toBe(7);
});

test('a worker in another process, on the same database, runs the job the web server left queued and puts back one whose runner died', async () => {
  const db = await appDb(), o = await org(db), admin = o.actor;
  const queued = await job(admin);
  const old = new Date(Date.now() - 20 * 60_000).toISOString();
  const dead = await job(admin, { status: 'running', started_at: old, heartbeat_at: old });
  const fresh = await job(admin, { agent: 'admin', status: 'running', started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() }); // being run by the web server right now
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await server.start();
  const port = (server as unknown as { server: { address(): AddressInfo } }).server.address().port;
  const pgdb = openPostgres(`postgres://postgres@127.0.0.1:${port}/postgres`);
  try {
    const dal = new TenantDal(pgdb, o.tenantId);
    const deps: TeamDeps = { st: storage(), jev, brain: async () => report('Compared them: the second is cheaper.') };
    expect(await runQueued(dal, deps)).toBe(1);
    const row = async (id: string) => (await admin.dal.find<{ status: string; attempts: number }>('agent_tasks', { id }))[0];
    expect((await row(queued)).status).toBe('done'); // seen through the first connection: the work is in the shared database
    expect(await row(dead)).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await row(fresh)).status).toBe('running'); // a beating job of another process is left alone
    expect(await deadLetters(admin.dal)).toEqual([]);
  } finally { await pgdb.close(); await server.stop(); }
}, 60_000);
