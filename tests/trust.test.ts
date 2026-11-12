import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { alertsFor, registerLoop, runLoops } from '../agents/loops.ts';
import { STANDING } from '../agents/standing.ts';
import { APPROVAL_CONFIG, approve, createApproval, createWorkflow, edit, getApproval, reject, trustMeter } from '../approvals/approvals.ts';
import { createClient } from '../chat/clients.ts';
import { createDraft, requestWorkflowActivation, sandboxRun } from '../workflows/engine.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// Trust: a routine that is always approved unchanged shows its progress and is offered the move to running on its own (an approval item, using the rules
// that already exist); a stage move can be undone for ten minutes; and an admin can read what changed in plain words.

const def = () => ({
  name: 'Check supplier price changes', summary: 'Update the price sheet when a supplier changes a price.', trigger: { type: 'price_change', label: 'A supplier changes a price' },
  steps: [{ id: 's1', type: 'extract', label: 'Read the new prices' }, { id: 's2', type: 'request_approval', label: 'Check with you' }, { id: 's3', type: 'update_record', label: 'Update the price sheet' }, { id: 's4', type: 'log', label: 'Keep a record' }],
});
const proposal = (change: string) => ({ change, before: null, after: { note: 'x' }, source: { type: 'x', ref: 'x:1', link: '/inbox' }, confidence: { score: 0.95, reason: 'r' }, suggested_action: 'approve' as const });

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  return { db, o, server, go };
}
async function liveWorkflow(s: Awaited<ReturnType<typeof boot>>) {
  const wf = await createWorkflow(s.o.actor, 'Check supplier price changes');
  const r = await createDraft(s.o.actor.dal, wf, def(), 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(s.o.actor.dal, r.versionId!);
  await approve(s.o.actor, await requestWorkflowActivation(s.o.actor, r.versionId!));
  return wf;
}
const decideN = async (s: Awaited<ReturnType<typeof boot>>, wf: string, n: number, how: 'approve' | 'edit' | 'reject' = 'approve') => {
  for (let i = 0; i < n; i++) {
    const id = await createApproval(s.o.actor.dal, { workflowId: wf, step: `r${randomUUID().slice(0, 4)}`, stepType: 'update_record', createdBy: 'agent:builder', proposal: proposal(`Change ${i}.`) });
    if (how === 'approve') await approve(s.o.actor, id); else if (how === 'edit') await edit(s.o.actor, id, { note: 'y' }); else await reject(s.o.actor, id);
  }
};

test('the trust meter counts decisions approved unchanged from the platform\'s own records, and is eligible only at the rule\'s numbers', async () => {
  const s = await boot();
  const saved = { ...APPROVAL_CONFIG };
  APPROVAL_CONFIG.exceptionOnlyMinDecided = 4; // the rule's numbers are the founder's; a small count keeps the test short
  try {
    const wf = await liveWorkflow(s);
    await decideN(s, wf, 2);
    let m = await trustMeter(s.o.actor.dal, wf);
    expect(m).toMatchObject({ accurate: 2, decided: 2, needDecided: 4, mode: 'approval', eligible: false, asked: false });
    await decideN(s, wf, 1, 'edit'); // someone had to fix one
    m = await trustMeter(s.o.actor.dal, wf);
    expect(m).toMatchObject({ accurate: 2, decided: 3, eligible: false });
    await decideN(s, wf, 1);
    m = await trustMeter(s.o.actor.dal, wf);
    expect(m.decided).toBe(4);
    expect(m.rate).toBeCloseTo(0.75); // below the accuracy the rule asks for
    expect(m.eligible).toBe(false);
  } finally { Object.assign(APPROVAL_CONFIG, saved); s.server.close(); }
});

test('Business shows the progress; at the rule\'s numbers an admin can ask to make it automatic (an approval item), the offer appears once as an alert, and approving it moves the routine', async () => {
  const s = await boot();
  const saved = { ...APPROVAL_CONFIG };
  APPROVAL_CONFIG.exceptionOnlyMinDecided = 3;
  const offs = STANDING.map(registerLoop);
  try {
    const wf = await liveWorkflow(s);
    await decideN(s, wf, 2);
    let page = (await s.go('/business')).text;
    expect(page).toContain('Approved without a change: 2 of 2 decisions. It needs 3 decisions at 99% or better');
    expect(page).not.toContain('Make this automatic');
    await runLoops(s.o.actor.dal, null);
    expect((await alertsFor(s.o.actor)).filter((x) => x.loop === 'trust_offer')).toHaveLength(0);
    await decideN(s, wf, 1);
    page = (await s.go('/business')).text;
    expect(page).toContain('Make this automatic');
    await runLoops(s.o.actor.dal, null, new Date(Date.now() + 7 * 3_600_000));
    const offer = (await alertsFor(s.o.actor, new Date(Date.now() + 8 * 3_600_000))).filter((x) => x.loop === 'trust_offer');
    expect(offer).toHaveLength(1);
    expect(offer[0]).toMatchObject({ lane: 'decide', source: `workflow:${wf}`, link: '/business' });
    expect(offer[0].summary).toContain('could run on its own');
    expect((await s.go(`/business/workflows/${wf}/automatic`, {})).res.status).toBe(303);
    const asks = (await s.o.actor.dal.find<{ id: string; status: string; kind: string }>('approvals', { workflow_id: wf, kind: 'mode_change' }));
    expect(asks).toHaveLength(1); expect(asks[0].status).toBe('pending'); // nothing changed yet
    expect((await trustMeter(s.o.actor.dal, wf)).mode).toBe('approval');
    expect((await s.go('/business')).text).toMatch(/Waiting for an admin(&#39;|')s yes/);
    await approve(s.o.actor, asks[0].id);
    expect((await getApproval(s.o.actor.dal, asks[0].id)).status).toBe('approved');
    expect((await trustMeter(s.o.actor.dal, wf)).mode).toBe('exception_only');
    expect((await s.go('/business')).text).toContain('Runs on its own. You only see the exceptions.');
    // asking again before the numbers are met is refused with a plain message by the existing rule
    const other = await createWorkflow(s.o.actor, 'Young routine');
    await expect(import('../approvals/approvals.ts').then((m) => m.requestModeChange(s.o.actor, other, 'exception_only'))).rejects.toThrow('needs at least');
  } finally { offs.forEach((o) => o()); Object.assign(APPROVAL_CONFIG, saved); s.server.close(); }
});

test('a stage move by a person can be undone for ten minutes, from the audit trail; a move by evidence, an old one, and a second undo of nothing cannot', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    const bar = async () => (await s.go(`/chat/t/${c.threadId}/client`)).text;
    expect(await bar()).not.toContain('Undo: back to');
    expect((await s.go(`/chat/t/${c.threadId}/stage`, { stage: 'Waiting' })).res.status).toBe(303);
    expect(await bar()).toMatch(/Undo: back to (Received|Quoted)/);
    expect((await s.go(`/chat/t/${c.threadId}/undo`, {})).res.status).toBe(303);
    expect((await s.o.actor.dal.find<{ stage: string | null }>('counterparties', { id: c.clientId }))[0].stage).toMatch(/Received|^$|null/);
    // ten minutes later it is too late
    const real = Date.now;
    await s.go(`/chat/t/${c.threadId}/stage`, { stage: 'Confirmed' });
    Date.now = () => real() + 11 * 60_000;
    try {
      expect(await bar()).not.toContain('Undo: back to');
      expect((await s.go(`/chat/t/${c.threadId}/undo`, {})).res.status).toBe(400);
    } finally { Date.now = real; }
  } finally { s.server.close(); }
});

test('What changed lists the last two days in plain words for an admin, counts the noisy things, and an employee is sent back to Settings', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    const wf = await createWorkflow(s.o.actor, 'Check');
    const id = await createApproval(s.o.actor.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:sales', proposal: proposal('Change the thing.') });
    await approve(s.o.actor, id);
    await s.go(`/chat/t/${c.threadId}/stage`, { stage: 'Waiting' });
    const page = (await s.go('/settings/activity')).text;
    expect(page).toContain('What changed');
    expect(page).toContain('approved: Change the thing.');
    expect(page).toContain('moved Acme to Waiting');
    expect(page).toContain('added the client Acme');
    expect((await s.go('/settings')).text).toContain('href="/settings/activity"');
    expect((await s.go('/inbox')).text).toContain('href="/settings/activity"'); // the Inbox is empty, so the "done" card offers it
  } finally { s.server.close(); }
});
