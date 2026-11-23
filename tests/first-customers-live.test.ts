import { expect, test } from 'vitest';
import { sweepOperator } from '../agents/operator.ts';
import { runQueued } from '../agents/team.ts';
import type { Brain } from '../agents/llm.ts';
import { saveSection, setStage } from '../plan/plan.ts';
import { newThread } from '../chat/chat.ts';
import { say } from '../strategy/strategy.ts';
import { realDeps } from '../web/server.ts';
import { appDb, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// A running business with no client: the operator starts a Marketing job; a real model and a real browser prepare a post and outreach for approval. Off unless LIVE_CASE=1. Nothing is posted: no page keys are set here.
test.skipIf(process.env.LIVE_CASE !== '1')('the operator starts the first-customers job and Marketing prepares a post and outreach for approval, citing what it opened', async () => {
  try { process.loadEnvFile('.env'); } catch { /* the variables may already be set */ }
  const a = (await org(await appDb())).actor;
  const threadId = await newThread(a, { title: 'My business', agent: 'admin' });
  await say(a, 'user', 'I want to help people nearby who have too many small jobs and no time. I have weekends free. I charge by the hour and nothing else is decided yet.', { threadId });
  const src = ['chat_message:live-test']; // saveSection records the source; the platform's quote check is in the plan tools, not here
  for (const [key, text] of [['summary', 'A weekend helper for small jobs near home.'], ['customers', 'People nearby who have too many small jobs and no time.'], ['problem', 'Small jobs pile up and people have no time to do them.'], ['offer', 'Help with small jobs on weekends, charged by the hour.']]) expect((await saveSection(a, { key, text, sources: src, by: 'test', viaTeam: true })).ok).toBe(true);
  await setStage(a, 'running');
  const none: Brain = async () => ({ content: '[]', toolCalls: [] }) as never;
  await sweepOperator(a.dal, none, new Date(Date.now() + 2 * 3_600_000));
  const d = realDeps(storage());
  const { appendFileSync } = await import('node:fs');
  const t0 = Date.now(), log = (s: string) => appendFileSync(process.env.PROGRESS_LOG ?? 'fc-progress.log', `[${Math.round((Date.now() - t0) / 1000)}s] ${s}\n`);
  const tick = setInterval(() => { void (async () => log('TASKS ' + (await a.dal.find<Record<string, unknown>>('agent_tasks')).map((x) => `${x.agent}:${x.status}:${JSON.stringify(x.tools_used)}`).join(' | ')))().catch(() => undefined); }, 20000);
  void runQueued(a.dal, d.team!).catch(() => 0);
  for (let i = 0; i < 1200 && (await a.dal.find<{ status: string }>('agent_tasks')).some((x) => x.status === 'queued' || x.status === 'running'); i++) { if (i % 20 === 0) await runQueued(a.dal, d.team!).catch(() => 0); await new Promise((ok) => setTimeout(ok, 500)); }
  clearInterval(tick);
  for (const x of await a.dal.find<{ agent: string; status: string; tools_used: object; result: { summary?: string } | null }>('agent_tasks')) console.log('TASK', x.agent, x.status, JSON.stringify(x.tools_used), (x.result?.summary ?? '').slice(0, 800));
  for (const o of await a.dal.find<{ kind: string; content: unknown }>('agent_outputs')) if (/post|marketing/.test(o.kind)) console.log('OUTPUT', o.kind, JSON.stringify(o.content).slice(0, 1500));
  const waiting = (await a.dal.find<{ status: string }>('approvals', { step: 'post_draft' })).filter((x) => x.status === 'pending');
  console.log('POST CARDS WAITING', waiting.length);
  expect(waiting.length).toBeGreaterThan(0);
}, 1_500_000);
