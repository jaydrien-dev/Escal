import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test, vi } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { allPaused, setAllPaused } from '../agents/core.ts';
import { alertsFor, registerLoop, runLoops, type Loop } from '../agents/loops.ts';
import { startTask, runQueued } from '../agents/team.ts';
import { createClient } from '../chat/clients.ts';
import { pollOnce, connectMailbox, type MailDeps } from '../integrations/mailbox.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { listen } from '../web/server.ts';
import { fixtureAssist, storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// The big red button: everything that works on its own stops, people can still chat and approve, nothing is lost, and only an admin can press it.

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = async (email: string, code?: string) => {
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email, password: PW, ...(code && { code }) });
    return go;
  };
  return { db, o, server, login };
}

test('only an admin can pause; pausing and resuming are audited; pressing it twice changes nothing', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const emp = await authenticate(db, (await addMember(db, a, 'e@x.test', 'employee')).token);
  expect(await allPaused(a.dal)).toBe(false);
  await expect(setAllPaused(emp, true)).rejects.toThrow('admin only');
  await setAllPaused(a, true); await setAllPaused(a, true);
  expect(await allPaused(a.dal)).toBe(true);
  expect(await a.dal.find('audit_log', { action: 'platform.paused' })).toHaveLength(1);
  await setAllPaused(a, false);
  expect(await allPaused(a.dal)).toBe(false);
  expect(await a.dal.find('audit_log', { action: 'platform.resumed' })).toHaveLength(1);
});

test('while paused the helpers\' standing checks, queued jobs and mailbox reading do nothing, and when resumed they carry on', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  let looked = 0;
  const l: Loop = { id: 'pause_check', agent: 'admin', title: 'T', goal: 'T', reads: [], everyMinutes: 1, usesModel: false, look: async () => { looked++; return []; } };
  const off = registerLoop(l);
  try {
    await setAllPaused(a, true);
    await runLoops(a.dal, null, new Date());
    expect(looked).toBe(0);
    // a job waiting for a helper stays waiting
    const id = await startTask(a, 'research', 'Find something');
    expect(await runQueued(a.dal, { brain: async () => { throw new Error('must not be called'); }, st: storage(), jev: allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: {} }; } } }) })).toBe(0);
    expect((await a.dal.find<{ status: string }>('agent_tasks', { id }))[0].status).toBe('queued');
    // the mailbox is not even opened
    const env = { CREDENTIAL_KEY: randomBytes(32).toString('hex') };
    await connectMailbox(a, { host: 'mail.example.test', username: 'me@mail.example.test', password: 'pw-123456' }, env);
    const connect = vi.fn();
    const deps: MailDeps = { st: storage(), assist: fixtureAssist(a), router: pendingRouter, connect: connect as never, net: { env, fetch: vi.fn() as unknown as typeof fetch } };
    expect(await pollOnce(db, deps, [a.dal.tenantId])).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    await setAllPaused(a, false);
    await runLoops(a.dal, null, new Date());
    expect(looked).toBe(1); // nothing was lost: it runs on resume
    expect((await alertsFor(a)).length).toBe(0);
  } finally { off(); }
});

test('a banner on every page says everything is paused, with a Resume button for admins only; chat and approvals still work; the Settings button pauses and resumes', async () => {
  const s = await boot();
  try {
    const admin = await s.login('a@x.test', totpNow(s.o.secret));
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await s.login('e@x.test');
    expect((await admin('/inbox')).text).not.toContain('Everything automatic is paused');
    expect((await admin('/settings')).text).toContain('Pause everything');
    expect((await admin('/settings/pause/on', {})).res.status).toBe(303);
    const a1 = (await admin('/inbox')).text;
    expect(a1).toContain('Everything automatic is paused. Chat and approvals still work.');
    expect(a1).toContain('action="/settings/pause/off"');
    const e1 = (await emp('/inbox')).text;
    expect(e1).toContain('Everything automatic is paused');
    expect(e1).not.toContain('/settings/pause/off'); // only admins get the button
    expect((await emp('/settings/pause/off', {})).res.status).not.toBe(303); // and an employee cannot press it
    expect(await allPaused(s.o.actor.dal)).toBe(true);
    // people can still work: a note in a client chat
    const emp2 = await authenticate(s.db, e.token);
    const c = await createClient(emp2, 'Acme', { email: 'a@acme.example.test' });
    expect((await emp(`/chat/t/${c.threadId}/note`, { text: 'Called, wants a price.' })).res.status).toBe(303);
    expect((await admin('/settings/pause/off', {})).res.status).toBe(303);
    expect((await admin('/inbox')).text).not.toContain('Everything automatic is paused');
  } finally { s.server.close(); }
});
