import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { messages, newThread, send } from '../chat/chat.ts';
import { caseTools } from '../chat/case.ts';
import { llmQuoter } from '../agents/llm.ts';
import { realDeps } from '../web/server.ts';
import { appDb, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// A real model and the real Jev, on a synthetic business, through the same chat path a person uses (nothing is sent anywhere). Off unless LIVE_CASE=1.
test.skipIf(process.env.LIVE_CASE !== '1')('a brand-new chat: the Admin coordinates and the helpers talk to each other in the chat', async () => {
  try { process.loadEnvFile('.env'); } catch { /* the variables may already be set */ }
  const a = (await org(await appDb())).actor;
  const sup = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  const d = realDeps(storage());
  d.team = { ...d.team!, delegateWaitMs: 120_000, extra: (x, th) => caseTools(x, th, { quoter: llmQuoter }) };
  const t = await newThread(a, { title: 'New chat', agent: null });
  const r = await send(a, d, process.env.LIVE_SAY ?? 'Look into who could supply 500 units of item-one next month, what it would cost us, and tell me what you think we should charge.', t);
  console.log('ROUTED', JSON.stringify(r));
  for (let i = 0; i < 700 && (await a.dal.find<{ status: string }>('agent_tasks')).some((x) => x.status === 'queued' || x.status === 'running'); i++) await new Promise((ok) => setTimeout(ok, 500));
  const msgs = await messages(a, t);
  console.log(msgs.map((m) => `[${m.agent ?? (m.role === 'user' ? 'you' : 'agent')}] ${m.content.slice(0, 900)}`).join('\n---\n'));
  // What was made, saved where a person can open it (SHOT_DIR/live-art-*).
  const { listArtifacts, artifactFile } = await import('../artifacts/artifacts.ts');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const out = process.env.SHOT_DIR ?? '.'; mkdirSync(out, { recursive: true });
  for (const x of await listArtifacts(a)) { console.log('ARTIFACT', x.kind, x.title, x.files.map((f) => f.format).join(','), '\n', x.source.slice(0, 600)); for (const f of x.files) { const g = await artifactFile(a, d.team!.st, x.id, f.format); if (g) writeFileSync(`${out}/live-art-${x.kind}.${f.format === 'jpeg' ? 'jpg' : f.format}`, g.bytes); } }
  expect(msgs.filter((m) => m.agent).length).toBeGreaterThan(0); // somebody answered
}, 600_000);
