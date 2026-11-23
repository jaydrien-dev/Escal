import { expect, test } from 'vitest';
import { messages, newThread, send } from '../chat/chat.ts';
import { caseTools } from '../chat/case.ts';
import { llmQuoter } from '../agents/llm.ts';
import { runQueued } from '../agents/team.ts';
import { setFlag } from '../config/flags.ts';
import { listErrands } from '../compliance/errands.ts';
import { realDeps } from '../web/server.ts';
import { appDb, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// A real model and a real browser: Research lists the errands for starting a business, from an official page it opens. Off unless LIVE_CASE=1. Prints what it saved so the sources can be checked by hand.
test.skipIf(process.env.LIVE_CASE !== '1')('Research lists what the owner must do to register a business, from an official page it opened', async () => {
  try { process.loadEnvFile('.env'); } catch { /* the variables may already be set */ }
  const a = (await org(await appDb())).actor;
  await setFlag(a.dal, 'compliance', true, 'test');
  const d = realDeps(storage());
  d.team = { ...d.team!, delegateWaitMs: 120_000, extra: (x, th) => caseTools(x, th, { quoter: llmQuoter }) };
  const t = await newThread(a, { title: 'New chat', agent: null });
  const r = await send(a, d, process.env.LIVE_SAY ?? 'Research agent, I want to register a small business in Malaysia. Open the official public page for it and list the steps I have to do myself with save_errand, and say which steps I should ask an accountant or a lawyer about.', t);
  console.log('ROUTED', JSON.stringify(r));
  const { appendFileSync } = await import('node:fs');
  const t0 = Date.now(), log = (s: string) => appendFileSync(process.env.PROGRESS_LOG ?? 'errand-progress.log', `[${Math.round((Date.now() - t0) / 1000)}s] ${s}\n`);
  const tick = setInterval(() => { void (async () => { const ts = await a.dal.find<Record<string, unknown>>('agent_tasks'); const rs = await a.dal.find<Record<string, unknown>>('portal_runs'); const fs = await a.dal.find<Record<string, unknown>>('form_requests'); log('FORMS ' + JSON.stringify(fs.map((f) => ({ status: f.status, spec: f.spec })).slice(-3)).slice(0, 900)); log('TASKS ' + ts.map((x) => `${x.agent}:${x.status}:calls${x.model_calls}:${JSON.stringify(x.tools_used)}`).join(' | ') + ' RUNS ' + rs.map((x) => `${x.status}:${(x.steps as unknown[] | null)?.length ?? 0}steps`).join(' | ')); })().catch((e) => log('tick failed ' + e)); }, 15000);
  // The server's background pass (ops/sweep.ts) starts waiting jobs once a minute; a test has no such timer, so it is called here.
  for (let i = 0; i < 1000 && (await a.dal.find<{ status: string }>('agent_tasks')).some((x) => x.status === 'queued' || x.status === 'running'); i++) { if (i % 4 === 0) await runQueued(a.dal, d.team!).catch(() => 0); if (i % 120 === 0) console.log(`t=${i / 2}s`, (await a.dal.find<{ agent: string; status: string; tools_used: object }>('agent_tasks')).map((x) => `${x.agent}:${x.status}:${JSON.stringify(x.tools_used)}`).join(' | ')); await new Promise((ok) => setTimeout(ok, 500)); }
  console.log((await messages(a, t)).map((m) => `[${m.agent ?? (m.role === 'user' ? 'you' : 'agent')}] ${m.content.slice(0, 1200)}`).join('\n---\n'));
  clearInterval(tick);
  for (const x of await a.dal.find<{ agent: string; status: string; tools_used: object; model_calls: number; result: { summary?: string } | null }>('agent_tasks')) console.log('TASK', x.agent, x.status, JSON.stringify(x.tools_used), 'calls', x.model_calls, (x.result?.summary ?? '').slice(0, 600));
  const e = await listErrands(a, true);
  console.log('ERRANDS', JSON.stringify(e, null, 1).slice(0, 6000));
  expect(e.length).toBeGreaterThan(0);
}, 900_000);
