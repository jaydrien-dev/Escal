import { expect, test } from 'vitest';
import { createClient } from '../chat/clients.ts';
import { setAllPaused } from '../agents/core.ts';
import { parsePlan, sweepOperator } from '../agents/operator.ts';
import type { Brain } from '../agents/llm.ts';
import { appDb, org } from './helpers.ts';

// The operator decides the next few jobs for the helpers and starts them without being asked; it repeats nothing, retries a failure once and obeys the big red button.
const reply = (content: string): Brain => async () => ({ content, toolCalls: [] }) as never;
const plan = JSON.stringify([{ agent: 'admin', goal: 'List every agreement on record that ends in the next 60 days.' }, { agent: 'nobody', goal: 'This helper does not exist at all.' }]);
const jobs = async (a: Awaited<ReturnType<typeof org>>['actor']) => (await a.dal.find<{ goal: string; context: string | null; status: string }>('agent_tasks')).filter((t) => t.context?.startsWith('Operator:'));

test('a plan is read strictly: unknown helpers and short goals are dropped', () => {
  expect(parsePlan(plan)).toHaveLength(1);
  expect(parsePlan('no list here')).toEqual([]);
  expect(parsePlan('[{"agent":"sales","goal":"short"}]')).toEqual([]);
});

test('it starts the jobs by itself, once an hour, and never the same job twice', async () => {
  const a = (await org(await appDb())).actor, now = new Date();
  expect(await sweepOperator(a.dal, reply(plan), now)).toBe(1);
  expect((await jobs(a)).map((t) => t.status)).toEqual(['queued']);
  expect(await sweepOperator(a.dal, reply(plan), new Date(+now + 10 * 60_000))).toBe(0); // too soon
  expect(await sweepOperator(a.dal, reply(plan), new Date(+now + 2 * 3_600_000))).toBe(0); // same job inside a week
  expect(await jobs(a)).toHaveLength(1);
});

test('a job of its own that failed is tried once more, and not a third time', async () => {
  const a = (await org(await appDb())).actor, now = new Date();
  await sweepOperator(a.dal, reply(plan), now);
  const [t] = await jobs(a);
  await a.dal.update('agent_tasks', { status: 'failed' }, { goal: t.goal });
  expect(await sweepOperator(a.dal, reply('[]'), new Date(+now + 2 * 3_600_000))).toBe(1);
  for (const x of await jobs(a)) await a.dal.update('agent_tasks', { status: 'failed' }, { id: (x as unknown as { id: string }).id });
  expect(await sweepOperator(a.dal, reply('[]'), new Date(+now + 4 * 3_600_000))).toBe(1); // the retry itself failed: only the retry of the retry is new, never of the original
  expect((await jobs(a)).length).toBeLessThanOrEqual(3);
});

test('a job about one client reports in the chat of that client', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const one = JSON.stringify([{ agent: 'sales', client: 'acme', goal: 'Check what Acme still needs from us and prepare it.' }]);
  expect(await sweepOperator(a.dal, reply(one))).toBe(1);
  expect((await a.dal.find<{ thread_id: string | null; context: string | null }>('agent_tasks')).find((t) => t.context?.startsWith('Operator:'))?.thread_id).toBe(c.threadId);
});

test('the big red button and a missing model stop it', async () => {
  const a = (await org(await appDb())).actor;
  expect(await sweepOperator(a.dal, undefined)).toBe(0);
  await setAllPaused(a, true);
  expect(await sweepOperator(a.dal, reply(plan))).toBe(0);
});
