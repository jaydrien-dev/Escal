import { expect, test } from 'vitest';
import { postState } from '../agents/team.ts';
import { createClient } from '../chat/clients.ts';
import { flowOf } from '../web/flow.ts';
import { appDb, org } from './helpers.ts';

test('the live view: the client\'s stage, who is acting and who is idle, and the latest events, all from records', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  expect(Object.keys((await flowOf(a, c.threadId)).actors)).toEqual([]); // nothing yet
  await postState(a.dal, c.threadId, 'sales', 'talking', 'admin');
  await postState(a.dal, c.threadId, 'research', 'doing', 'Find out who Acme is');
  await postState(a.dal, c.threadId, 'research', 'done');
  const now = new Date();
  const f = await flowOf(a, c.threadId, now);
  expect(f.client).toBe('Acme');
  expect(f.stages.length).toBeGreaterThan(1);
  expect(f.actors.sales).toEqual({ kind: 'talking', detail: 'admin' });
  expect(f.actors.research.kind).toBe('done'); // the latest state wins
  expect(f.events[0]).toMatchObject({ agent: 'research', kind: 'done' }); // newest first
  const later = await flowOf(a, c.threadId, new Date(now.getTime() + 10 * 60_000));
  expect(later.actors.sales.kind).toBe('idle'); // an old state is idle, not blinking for ever
});
