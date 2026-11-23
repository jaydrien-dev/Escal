import { expect, test } from 'vitest';
import type { Brain } from '../agents/llm.ts';
import { send } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import type { Jev } from '../decisions/jev.ts';
import { appDb, disciplined, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// Founder, 24 Nov 2026: a client's workspace has a small box again. Typing asks, answers and decides; it never starts team work (that is what a briefing is for), and says so plainly.
const pick = (criteria: Record<string, string>): string => ('team' in criteria ? 'team' : 'job' in criteria && 'chat' in criteria ? 'job' : 'admin' in criteria ? 'admin' : 'other' in criteria ? 'other' : Object.keys(criteria)[0]);
const jev: Jev = { threshold: 0.7, client: { async call(_s, qs) { const q = (qs as unknown as { q: { criteria: Record<string, string> } }).q; return { model: 'jev-test', answers: { q: { choice: pick(q.criteria), confidence: 0.95 } } }; } } };
const brain: Brain = async (req) => disciplined({ content: 'ok', toolCalls: [] }, req.messages);
const writer = { model: 'x', promptVersion: 'x', write: async () => 'ok' };

test('typing in a client workspace never starts team work, and says what to do instead', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const deps = { jev, writer, team: { brain, st: storage(), jev } };
  await send(a, { ...deps, noWork: true }, 'Plan with the team how to win more business from Acme', c.threadId);
  const said = (await a.dal.find<{ agent: string | null; content: string }>('chat_messages', { thread_id: c.threadId })).filter((m) => m.agent).map((m) => m.content).join('\n');
  expect(said).toContain('Call a briefing');
  expect(said).not.toContain('pulling the team in');
  expect((await a.dal.find('agent_tasks')).length).toBe(0); // no coordinator, no helper job
});
