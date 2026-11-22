import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { createClient, setClientStage, stageList } from '../chat/clients.ts';
import { homeHints } from '../web/suggest.ts';
import { appDb, org } from './helpers.ts';

// The Home tab's suggestions come from what is really going on in the business, and a helper with nothing real to suggest gets none (the fixed starter phrases fill in).
test('suggestions: a new client to quote, a client to follow up, a finding nobody dealt with; nothing invented', async () => {
  const a = (await org(await appDb())).actor;
  const stages = await stageList(a);
  expect(await homeHints(a, stages)).toEqual({}); // an empty business: nothing to say
  await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const b = await createClient(a, 'Bolt', { email: 'bolt@client.example.test' });
  await setClientStage(a, b.clientId, stages[1]);
  await a.dal.insert('loop_alerts', { id: randomUUID(), loop: 'expiring', agent: 'admin', key: 'k1', summary: 'The business licence ends on 1 Dec', reason: 'r', source: 'document:x', lane: 'work' });
  await a.dal.insert('loop_alerts', { id: randomUUID(), loop: 'expiring', agent: 'admin', key: 'k2', summary: 'Snoozed one', reason: 'r', source: 'document:y', lane: 'work', snooze_until: new Date(Date.now() + 86_400_000).toISOString() });
  const h = await homeHints(a, stages);
  expect(h.sales).toHaveLength(2); expect(h.sales).toContainEqual({ key: 'quote', vars: { name: 'Acme' } }); expect(h.sales).toContainEqual({ key: 'followup', vars: { name: 'Bolt' } });
  expect(h.admin).toEqual([{ key: 'alert', vars: { what: 'The business licence ends on 1 Dec' } }]); // the snoozed one is left out
  expect(h.research).toBeUndefined();
});
