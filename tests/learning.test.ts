import { expect, test } from 'vitest';
import { agentChat } from '../agents/chat.ts';
import { writeClientReply } from '../agents/chat.ts';
import { brief } from '../agents/brief.ts';
import { changes, lessonsBrief, proposeLessons, recentLessons } from '../agents/lessons.ts';
import { approve, createApproval, createWorkflow, edit, reject, type NewApproval } from '../approvals/approvals.ts';
import type { Jev } from '../decisions/jev.ts';
import { listItems } from '../memory/memory.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

const jevGeneral: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }; } } });

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const wf = await createWorkflow(admin, 'Replies');
  const make = (step: string, after: unknown, change = 'Approve this reply?'): NewApproval => ({
    workflowId: wf, step, stepType: 'update_record', createdBy: 'agent:sales', modelVersion: 'm', promptVersion: 'p', deadline: new Date(Date.now() + 86_400_000),
    proposal: { change, before: null, after, source: { type: 'message', ref: 'message:x', link: '/messages/x' }, confidence: { score: 'pending', reason: 'r' }, suggested_action: 'approve' },
  });
  const decided = async (step: string, after: unknown, how: 'edit' | 'approve' | 'reject', edited?: unknown, reason?: string) => {
    const id = await createApproval(admin.dal, make(step, after));
    if (how === 'edit') await edit(admin, id, edited, reason); else if (how === 'approve') await approve(admin, id); else await reject(admin, id, reason);
    return id;
  };
  return { db, admin, decided };
}

test('what changed between a proposal and the person\'s version is read as short lines', () => {
  expect(changes({ text: 'Dear Ann,\nHello' }, { text: 'Hi Ann,\nHello' })).toEqual({ keys: ['text'], lines: ['text: Dear Ann,\nHello → Hi Ann,\nHello'] });
  expect(changes({ price: 12, currency: 'USD' }, { price: 11.5, currency: 'USD' })).toEqual({ keys: ['price'], lines: ['price: 12 → 11.5'] });
  expect(changes({ a: 1 }, { a: 1 }).keys).toEqual([]);
  expect(changes('x', 'y').lines).toEqual(['x → y']);
});

test('lessons come only from real decisions: an edit, or a rejection; a plain approval teaches nothing, and old ones fall away', async () => {
  const s = await setup();
  await s.decided('message_review', { text: 'Dear Ann, we regret to inform you' }, 'edit', { text: 'Hi Ann, sorry about that' }, 'too stiff');
  await s.decided('message_review', { text: 'ok' }, 'approve');
  await s.decided('quote_review', { margin: 0.05 }, 'reject', undefined, 'margin too low');
  const lessons = await recentLessons(s.admin.dal);
  expect(lessons.map((l) => [l.kind, l.step, l.reason])).toEqual(expect.arrayContaining([['edited', 'message_review', 'too stiff'], ['rejected', 'quote_review', 'margin too low']]));
  expect(lessons).toHaveLength(2);
  expect(await recentLessons(s.admin.dal, new Date(Date.now() + 100 * 86_400_000))).toEqual([]); // outside the window
});

test('every helper is told the recent corrections, labelled as corrections and not as rules; with nothing to learn from, nothing is added', async () => {
  const s = await setup();
  expect(await lessonsBrief(s.admin)).toBe('');
  expect(await brief(s.admin)).not.toContain('Recent corrections');
  await s.decided('message_review', { text: 'Dear Ann, we regret to inform you' }, 'edit', { text: 'Hi Ann, sorry about that' }, 'too stiff');
  const text = await brief(s.admin);
  expect(text).toContain('Recent corrections by this team');
  expect(text).toContain('not confirmed rules');
  expect(text).toContain('message review, changed: text: Dear Ann, we regret to inform you → Hi Ann, sorry about that (reason given: too stiff)');
  // it reaches a helper's prompt and the client-email writer's prompt
  const seen: string[] = [];
  const w = { model: 'm', promptVersion: 'p', async write(system: string) { seen.push(system); return 'ok'; } };
  await agentChat(s.admin, 'sales', 'What should I say to Ann?', w);
  await writeClientReply(s.admin, w, 'Ann', 'When does it arrive?', '00000000-0000-0000-0000-000000000000');
  expect(seen).toHaveLength(2);
  for (const p of seen) expect(p).toContain('sorry about that');
});

test('no more than the most recent few are shown', async () => {
  const s = await setup();
  for (let i = 0; i < 12; i++) await s.decided('message_review', { text: `draft ${i}` }, 'edit', { text: `better ${i}` });
  expect(((await lessonsBrief(s.admin)).match(/^- /gm) ?? []).length).toBe(8);
});

test('the same kind of change made again becomes one memory proposal for a person, never two, and a single change proposes nothing', async () => {
  const s = await setup();
  await s.decided('message_review', { text: 'a' }, 'edit', { text: 'b' });
  expect(await proposeLessons(s.admin.dal, jevGeneral)).toBe(0); // once is not a pattern
  await s.decided('message_review', { text: 'c' }, 'edit', { text: 'd' });
  await s.decided('quote_review', { margin: 1 }, 'edit', { margin: 2 }); // another step, only once
  expect(await proposeLessons(s.admin.dal, jevGeneral)).toBe(1);
  const items = (await listItems(s.admin, { type: 'observation' }, 'all')).filter((i) => i.entity_key?.startsWith('lesson:'));
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ entity_key: 'lesson:message_review:text', field: 'usual correction', trust_level: 'agent_observed' });
  expect(items[0].status).toBe('proposed'); // waits for a person like every agent-observed item
  expect(items[0].source_reference).toMatch(/^approval:/);
  expect(items[0].value).toMatchObject({ step: 'message review', changed: ['text'], times: 2 });
  expect(await proposeLessons(s.admin.dal, jevGeneral)).toBe(0); // already proposed
});

test('one organisation never learns from another\'s corrections', async () => {
  const a = await setup();
  await a.decided('message_review', { text: 'a' }, 'edit', { text: 'b' });
  const other = await org(a.db, 'other@x.test');
  expect(await recentLessons(other.actor.dal)).toEqual([]);
  expect(await lessonsBrief(other.actor)).toBe('');
});
