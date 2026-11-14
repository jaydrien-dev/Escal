import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { setAllPaused } from '../agents/core.ts';
import type { AlertRow } from '../agents/loops.ts';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { sweepRenewals } from '../chat/renewals.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

// Renew it before it lapses: a current fact with an end date (a contract, a licence) that ends soon gets a note asking to renew, once. A client gets a preview in their chat;
// a supplier (no chat of its own) gets an Inbox alert with the note as its text. Nothing is made final or sent.
const jev: Jev = allowPrivacy({
  threshold: 0.7,
  client: { async call(_s, qs) { const keys = Object.keys((qs.q as Extract<JevQuestion, { type: 'choice' }>).criteria); return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('general') ? 'general' : keys[0], confidence: 0.95 } } }; } },
});
const DAY = 86_400_000;
const NOW = new Date('2026-11-14T10:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString().slice(0, 10);

async function setup() {
  const db = await appDb(); const a = (await org(db)).actor;
  const fact = async (key: string, field: string, validTo: string) => {
    const r = await addItem(a, jev, { type: 'fact', entityKey: key, field, value: 'on file', validTo, sourceReference: 'source_document:test#line 1' });
    await approveItem(a, r.inboxId!);
    return r.id;
  };
  return { db, a, fact };
}

test('an agreement with a client that ends within a month gets a note prepared in their chat, once; one far away, or already long over, gets nothing', async () => {
  const s = await setup();
  const acme = await createClient(s.a, 'Acme', { email: 'a@client.example.test' });
  const id = await s.fact('acme', 'service agreement', at(20));
  await s.fact('Acme', 'old licence', at(-90)); // ended long ago
  await s.fact('Acme', 'far agreement', at(200)); // not yet
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(1);
  const card = (await messages(s.a, acme.threadId)).at(-1)!;
  expect(card.content).toContain(`"service agreement" with Acme ends on ${at(20)}`);
  expect(card.content).toContain('Dear Acme,');
  expect(card.approval_id).toBeTruthy();
  expect((await s.a.dal.find('audit_log', { action: 'admin.renewal_prepared', entity: `memory_item:${id}` }))).toHaveLength(1);
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(0); // once
});

test('a supplier\'s agreement raises an alert with the note as its text (suppliers have no chat), once; a fact nobody is named for raises nothing', async () => {
  const s = await setup();
  const sup = randomUUID();
  await s.a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
  await s.fact('Supplier Alpha', 'price agreement', at(5));
  await s.fact('Somebody Else', 'lease', at(5));
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(1);
  const [al] = await s.a.dal.find<AlertRow>('loop_alerts', { loop: 'renewals' });
  expect(al).toMatchObject({ agent: 'admin', source: `counterparty:${sup}`, status: 'open', lane: 'work' });
  expect(al.summary).toContain(`price agreement with Supplier Alpha ends on ${at(5)}`);
  expect(al.draft).toContain('Hello Supplier Alpha,');
  expect(al.reason).toContain('not sent for you');
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(0); // once
  expect(await s.a.dal.find('loop_alerts', { loop: 'renewals' })).toHaveLength(1);
});

test('nothing is prepared while the big red button is on', async () => {
  const s = await setup();
  await createClient(s.a, 'Acme', { email: 'a@client.example.test' });
  await s.fact('Acme', 'service agreement', at(3));
  await setAllPaused(s.a, true);
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(0);
  await setAllPaused(s.a, false);
  expect(await sweepRenewals(s.a.dal, NOW)).toBe(1);
});
