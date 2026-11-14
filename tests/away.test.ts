import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { approve, createApproval, createWorkflow, delegate, revokeDelegation, type Proposal } from '../approvals/approvals.ts';
import { backFromAway, seenBack } from '../web/inboxextras.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Back from away: when the hand-over of a person's approvals has ended, they are welcomed back once with what happened, counted from records.
const proposal = (change: string): Proposal => ({ change, before: null, after: { price: 1 }, source: { type: 'email', ref: 'source_document:abc#line-4', link: '/sources/abc' }, confidence: { score: 'pending', reason: 'x' }, suggested_action: 'approve' });
async function setup() {
  const db = await appDb(); const o = await org(db); const admin = o.actor;
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const wf = await createWorkflow(admin, 'Routine');
  const card = (change: string) => createApproval(admin.dal, { workflowId: wf, step: 's1', stepType: 'update_record', proposal: proposal(change), deadline: new Date(Date.now() + 86_400_000), createdBy: 'agent:builder', modelVersion: 'm', promptVersion: 'p' });
  return { db, o, admin, emp, empId: e.profileId, card };
}

test('after the hand-over ends, the person sees who decided what for them, once; not while it lasts, not for the other person, not after two weeks', async () => {
  const s = await setup();
  const now = new Date();
  const d = await delegate(s.admin, s.empId, new Date(now.getTime() + 3_600_000), now);
  const one = await s.card('Update the price of item-one.'), two = await s.card('Update the price of item-two.'), left = await s.card('Update the price of item-three.');
  await approve(s.emp, one, undefined, new Date(now.getTime() + 60_000));
  await approve(s.emp, two, undefined, new Date(now.getTime() + 120_000));
  expect(await backFromAway(s.admin, new Date(now.getTime() + 1_800_000))).toBeNull(); // still away
  const later = new Date(now.getTime() + 2 * 3_600_000);
  const b = (await backFromAway(s.admin, later))!;
  expect(b).toMatchObject({ id: d, decidedN: 2, waiting: 1 });
  expect(b.decided.map((x) => x.text).join(' ')).toContain('item-one');
  expect(await backFromAway(s.emp, later)).toBeNull(); // it is the delegator's welcome, not the delegate's
  expect(await backFromAway(s.admin, new Date(now.getTime() + 20 * 86_400_000))).toBeNull(); // too long ago to matter
  await expect(seenBack(s.emp, d)).rejects.toThrow(/not yours/);
  await seenBack(s.admin, d);
  expect(await backFromAway(s.admin, later)).toBeNull(); // once
  void left;
});

test('ending the hand-over early counts as back; the Inbox shows the welcome with a "Got it" that hides it', async () => {
  const s = await setup();
  const d = await delegate(s.admin, s.empId, new Date(Date.now() + 3_600_000));
  const one = await s.card('Update the price of item-one.');
  await approve(s.emp, one);
  await revokeDelegation(s.admin, d);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    const page = (await go('/inbox')).text;
    expect(page).toContain('Welcome back');
    expect(page).toContain('decided 1 for you');
    expect((await go(`/inbox/away/seen/${d}`, {})).res.status).toBe(303);
    expect((await go('/inbox')).text).not.toContain('Welcome back');
  } finally { server.close(); }
});
