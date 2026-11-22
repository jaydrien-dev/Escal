import { expect, test } from 'vitest';
import type { Brain, ModelTurn } from '../agents/llm.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import { newThread } from '../chat/chat.ts';
import { stopThread } from '../chat/stop.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

// "Stop everything here": a waiting job is closed at once, a running one stops at the start of its next turn, another chat is left alone.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });

test('stop everything here: waiting and running jobs of this chat stop, another chat is untouched, and it is said in the chat', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const here = await newThread(a, { title: 'Here', agent: null }), other = await newThread(a, { title: 'Other', agent: null });
  const waiting = await startTask(a, 'research', 'A job that has not started', { threadId: here });
  const running = await startTask(a, 'research', 'A job in the middle of its work', { threadId: here });
  const elsewhere = await startTask(a, 'research', 'A job in another chat', { threadId: other });
  let turns = 0, release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const brain: Brain = async () => { turns++; if (turns === 1) await gate; return call('search_memory', { query: 'x' }); };
  const deps: TeamDeps = { brain, st: storage(), jev };
  const job = runTask(a, deps, running);
  while (turns < 1) await new Promise((ok) => setTimeout(ok, 20));
  expect(await stopThread(a, here)).toEqual({ jobs: 2, screens: 0 });
  release();
  const done = await job;
  expect(done.status).toBe('stopped');
  expect(turns).toBe(1); // it did not take another turn
  const status = async (id: string) => (await a.dal.find<{ status: string }>('agent_tasks', { id }))[0].status;
  expect(await status(waiting)).toBe('stopped');
  expect(await status(elsewhere)).toBe('queued');
  const said = (await a.dal.find<{ content: string; thread_id: string }>('chat_messages', { thread_id: here })).map((m) => m.content).join(' ');
  expect(said).toContain('pressed Stop');
}, 60_000);
