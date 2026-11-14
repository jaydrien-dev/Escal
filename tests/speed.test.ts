import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { messages, newThread, send, type ChatDeps } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// Speed (founder, 13 Nov 2026): the questions asked about a message do not wait for each other.
function slowJev() {
  const m = { now: 0, max: 0, calls: 0 };
  const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() {
    m.calls++; m.now++; m.max = Math.max(m.max, m.now);
    await new Promise((r) => setTimeout(r, 40));
    m.now--;
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'admin', confidence: 0.95 } } };
  } } });
  return { jev, m };
}
const writer = { model: 'stub', promptVersion: 't', write: async () => 'ok' };

test('in a client chat the action question and the routing question are in flight together', async () => {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await authenticate(db, (await addMember(db, admin, 'e@x.test', 'employee')).token);
  const { threadId } = await createClient(emp, 'Acme');
  const { jev, m } = slowJev();
  await send(emp, { jev, writer, drafter: undefined as never } as ChatDeps, 'how are you today?', threadId).catch(() => undefined);
  expect(m.calls).toBeGreaterThanOrEqual(2);
  expect(m.max).toBeGreaterThanOrEqual(2);
  expect((await messages(emp, threadId)).length).toBeGreaterThan(0);
});

test('in a general chat the quote-many, new-client and routing questions are in flight together', async () => {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const t = await newThread(admin, { title: 'General', agent: null });
  const { jev, m } = slowJev();
  const deps = { jev, writer, drafter: undefined as never, quoter: async () => ({ lines: [] }), clientReader: async () => ({}) } as unknown as ChatDeps;
  await send(admin, deps, 'how are you today?', t).catch(() => undefined);
  expect(m.max).toBeGreaterThanOrEqual(3);
});
