import { expect, test } from 'vitest';
import { backfillTalks, memoryBlock, memoryOf } from '../agents/own-memory.ts';
import { startTask } from '../agents/team.ts';
import { appDb, org } from './helpers.ts';

// Chats that ran before conversations were kept: what one helper handed to another and what came back is read from the records, once.
test('old hand-overs become each helper\'s own side of the talk, once, and nobody is told what it was not part of', async () => {
  const a = (await org(await appDb())).actor;
  const root = await startTask(a, 'admin', 'Coordinate the team: a new client');
  const kid = await startTask(a, 'research', 'Find out who Acme is', { parentId: root });
  await a.dal.update('agent_tasks', { status: 'done', result: { summary: 'Acme is a small buyer.', evidence: [] } }, { id: kid });
  const other = await startTask(a, 'sales', 'Price it', { parentId: root }); // still queued: not a finished talk
  expect(other).toBeTruthy();
  expect(await backfillTalks(a.dal)).toBe(1);
  expect((await memoryOf(a.dal, 'admin')).talks[0].text).toContain('I asked the Research helper: Find out who Acme is They said: Acme is a small buyer.');
  expect((await memoryOf(a.dal, 'research')).talks[0].text).toContain('The Admin helper asked me: Find out who Acme is I said: Acme is a small buyer.');
  expect((await memoryOf(a.dal, 'sales')).talks).toEqual([]);
  expect(await memoryBlock(a.dal, 'research')).not.toContain('I asked the Research');
  expect(await backfillTalks(a.dal)).toBe(0); // once per job
  expect((await memoryOf(a.dal, 'admin')).talks).toHaveLength(1);
});
