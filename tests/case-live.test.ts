import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { llmQuoter } from '../agents/llm.ts';
import { llmWriter } from '../agents/writer.ts';
import { realDeps } from '../web/server.ts';
import { caseTools, sweepCases } from '../chat/case.ts';
import { createClient } from '../chat/clients.ts';
import type { Jev } from '../decisions/jev.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// A real model, on a synthetic business (nothing is sent anywhere). Off unless LIVE_CASE=1: `LIVE_CASE=1 npx vitest run tests/case-live.test.ts`.
const live = process.env.LIVE_CASE === '1';
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: {} }; } } });

test.skipIf(!live)('a real model: the Admin leads, colleagues are brought in, and it all reads as a conversation in the client chat', async () => {
  try { process.loadEnvFile('.env'); } catch { /* the variables may already be set */ }
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Northwind Trading', { email: 'buyer@northwind.example.test' });
  const sup = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, thread_id: c.threadId, agent: null, content: 'New email from Northwind Trading <buyer@northwind.example.test>\nSubject: Prices for 500 units\n\nHello, we are a new buyer and would like prices for 500 units of item-one, delivered next month. Who handles this on your side?' });
  const st = storage(), real = realDeps(st).team!; // the same wiring the server uses: browser machines included
  expect(await sweepCases(a.dal, { ...real, jev, extra: (x, th) => caseTools(x, th, { quoter: llmQuoter, writer: llmWriter('chat-v1') }) })).toBe(1);
  // The swarm is fire-and-forget: wait until it has made a task, then until nothing is queued or running for 10 checks in a row (the old loop ended at once, before any task existed, and the test passed having proved nothing).
  let quiet = 0;
  for (let i = 0; i < 840 && quiet < 10; i++) {
    const ts = await a.dal.find<{ status: string }>('agent_tasks');
    quiet = ts.length > 0 && !ts.some((t) => t.status === 'queued' || t.status === 'running') ? quiet + 1 : 0;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 60 === 0) console.log(`t=${i / 2}s`, (await a.dal.find<{ agent: string; status: string; tools_used: object }>('agent_tasks')).map((x) => `${x.agent}:${x.status}:${JSON.stringify(x.tools_used)}`).join(' | '));
  }
  const msgs = (await a.dal.find<{ seq: number | string; agent: string | null; content: string }>('chat_messages', { thread_id: c.threadId })).sort((x, y) => Number(x.seq) - Number(y.seq));
  console.log(msgs.map((m) => `[${m.agent ?? 'client'}] ${m.content.slice(0, 2500)}`).join('\n---\n'));
  const tasks = await a.dal.find<{ agent: string; status: string; parent_id: string | null; model_calls: number }>('agent_tasks');
  for (const t of await a.dal.find<{ agent: string; transcript: { role: string; content: string }[] }>("agent_tasks")) console.log(t.agent, "TOOL ERRORS:", t.transcript.filter((m) => m.role === "tool" && /^Error/i.test(m.content)).map((m) => m.content.slice(0, 160)), "CALLED:", JSON.stringify(t.transcript.flatMap((m) => ((m as unknown as { tool_calls?: { function: { name: string } }[] }).tool_calls ?? []).map((c) => c.function.name))));
  console.log(tasks.map((t) => `${t.agent} ${t.status} calls=${t.model_calls} ${t.parent_id ? '(brought in)' : '(lead)'}`).join('\n'));
  expect(tasks.find((t) => !t.parent_id)!.agent).toBe('admin');
  expect(tasks.length).toBeGreaterThan(1); // the Admin really brought colleagues in
}, 600_000);
