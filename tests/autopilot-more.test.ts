import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { approve, createApproval, reject } from '../approvals/approvals.ts';
import { draftClientMessage } from '../agents/sales.ts';
import { appendAudit } from '../audit/audit.ts';
import { allowance, setAllowance, setAutopilot, sweepAutopilot, unsteadyKinds } from '../chat/autopilot.ts';
import { createClient } from '../chat/clients.ts';
import { setFlag } from '../config/flags.ts';
import { appDb, org } from './helpers.ts';

// Replies and posts may go by themselves when the owner allows them; a routine message goes after a day of silence; a kind the owner keeps rejecting stops (founder, 24 Nov 2026).
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
async function setup() {
  const db = await appDb(); const a = (await org(db)).actor;
  await setFlag(a.dal, 'third_party_send', true, a.profileId);
  await setAutopilot(a, true);
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  return { a, c };
}
type S = Awaited<ReturnType<typeof setup>>;
const status = async (s: S, id: string) => (await s.a.dal.find<{ status: string }>('approvals', { id }))[0].status;
async function reply(s: S, unchecked: number | undefined) {
  const r = await draftClientMessage(s.a, { clientId: s.c.clientId, kind: 'reply', quoteId: '', text: 'Thanks, we will ship on Friday.', unchecked });
  await s.a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: s.a.profileId, content: 'A reply', thread_id: s.c.threadId, approval_id: r.approvalId });
  return r.approvalId;
}

test('a reply goes by itself only when allowed, fully checked, held 30 minutes, and under the daily cap', async () => {
  const s = await setup();
  const ok = await reply(s, 0), unsure = await reply(s, 2), old = await reply(s, undefined);
  expect(await sweepAutopilot(s.a.dal, at(60))).toBe(0); // not allowed yet: replies always wait
  await setAllowance(s.a, ['reply'], 0);
  expect(await sweepAutopilot(s.a.dal, at(20))).toBe(0); // still inside the undo window
  expect(await sweepAutopilot(s.a.dal, at(40))).toBe(1);
  expect(await status(s, ok)).toBe('approved');
  expect(await status(s, unsure)).toBe('pending'); // a claim the platform could not trace: a person reads it
  expect(await status(s, old)).toBe('pending'); // an older reply with no check recorded
  // the daily cap
  for (let i = 0; i < 10; i++) await appendAudit(s.a.dal, { actor: 'system:autopilot', action: 'autopilot.done', entity: `approval:${randomUUID()}`, after: { kind: 'reply' } });
  const more = await reply(s, 0);
  expect(await sweepAutopilot(s.a.dal, at(40))).toBe(0);
  expect(await status(s, more)).toBe('pending');
});

test('a post goes by itself only when the owner allowed posts, after the hold', async () => {
  const s = await setup();
  const post = await createApproval(s.a.dal, { step: 'post_draft', createdBy: 'agent:marketing', proposal: { change: 'A post', before: null, after: { text: 'Hello' }, source: { type: 'post', ref: 'agent_output:x', link: '/x' }, confidence: { score: 'pending', reason: 'test' }, suggested_action: 'approve' } });
  expect(await sweepAutopilot(s.a.dal, at(60))).toBe(0);
  await setAllowance(s.a, ['post'], 0);
  expect(await sweepAutopilot(s.a.dal, at(10))).toBe(0);
  expect(await sweepAutopilot(s.a.dal, at(40))).toBe(1);
  expect(await status(s, post)).toBe('approved');
  expect((await s.a.dal.find<{ after: { kind: string } }>('audit_log', { action: 'autopilot.done' }))[0].after.kind).toBe('post');
});

test('a routine message nobody answered goes after 24 hours; silence never covers money, replies or posts, and can be switched off', async () => {
  const s = await setup();
  const rem = await draftClientMessage(s.a, { clientId: s.c.clientId, kind: 'reminder', quoteId: '', text: 'A friendly reminder.' });
  await s.a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: s.a.profileId, content: 'A reminder', thread_id: s.c.threadId, approval_id: rem.approvalId });
  const id = rem.approvalId;
  expect(await sweepAutopilot(s.a.dal, at(23 * 60))).toBe(0); // under a day
  await setAllowance(s.a, [], 0, 'MYR', 0, false);
  expect((await allowance(s.a.dal)).silence).toBe(false);
  expect(await sweepAutopilot(s.a.dal, at(25 * 60))).toBe(0); // switched off
  await setAllowance(s.a, [], 0, 'MYR', 0, true);
  const r = await reply(s, 0); // a reply is never sent by silence
  expect(await sweepAutopilot(s.a.dal, at(25 * 60))).toBe(1);
  expect(await status(s, id)).toBe('approved');
  expect(await status(s, r)).toBe('pending');
  expect((await s.a.dal.find<{ after: { silence?: boolean } }>('audit_log', { action: 'autopilot.done' }))[0].after.silence).toBe(true);
});

test('a kind the owner keeps rejecting or editing stops by itself until it is approved cleanly again', async () => {
  const s = await setup();
  await setAllowance(s.a, ['reply'], 0);
  for (let i = 0; i < 2; i++) await reject(s.a, await reply(s, 0), 'not like this');
  expect((await unsteadyKinds(s.a.dal)).has('reply')).toBe(true);
  const next = await reply(s, 0);
  expect(await sweepAutopilot(s.a.dal, at(60))).toBe(0);
  expect(await status(s, next)).toBe('pending');
  expect((await s.a.dal.find('audit_log', { action: 'autopilot.unsteady' })).length).toBe(1);
  for (let i = 0; i < 3; i++) await approve(s.a, await reply(s, 0)); // people approve it cleanly again
  expect((await unsteadyKinds(s.a.dal)).has('reply')).toBe(false);
});
