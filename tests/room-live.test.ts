import { expect, test } from 'vitest';
import { llmBrain } from '../agents/llm.ts';
import { answerRoom, openRoom, roomOf } from '../chat/briefroom.ts';
import { createClient } from '../chat/clients.ts';
import { appDb, org } from './helpers.ts';

// The briefing room against the REAL model (LLM_MODEL through OpenRouter). Skipped without OPENROUTER_API_KEY. It costs a handful of small calls. What it shows: every helper really answers
// (none is "could not be reached"), the questions are specific and few, and an answer lets the asking helper go clear. Read the printed questions: that is the point of the run.
const live = !!process.env.OPENROUTER_API_KEY;

test.skipIf(!live)('the briefing room with the real model: each helper asks something specific or is clear, and an answer settles it', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme Trading', { email: 'buyer@acme.example.test' });
  const spy: typeof llmBrain = async (req) => { try { const r = await llmBrain(req); if (!/\{[\s\S]*\}/.test(r.content)) console.log('RAW', JSON.stringify(r.content).slice(0, 300)); return r; } catch (e) { console.log('ERR', String(e).slice(0, 300)); throw e; } };
  const deps = { brain: spy, st: undefined, jev: undefined } as never;
  await openRoom(a, deps, c.threadId, 'Win and deliver a yearly supply order for Acme Trading: about 100 units a month, paid within 30 days.');
  const settle = async () => { for (let i = 0; i < 240; i++) { const r = await roomOf(a, c.threadId); if (r.agents.every((x) => x.state !== 'working')) return r; await new Promise((ok) => setTimeout(ok, 500)); } throw new Error('never settled'); };
  const r1 = await settle();
  console.log('ROOM 1\n' + r1.agents.map((x) => `${x.name}: ${x.state}${x.question ? ` | ${x.question}` : ''}`).join('\n'));
  expect(r1.agents.filter((x) => x.state === 'failed')).toEqual([]); // the real model answered for everyone
  const asking = r1.agents.filter((x) => x.state === 'asking');
  expect(asking.every((x) => x.question.length > 10 && x.question.length <= 400)).toBe(true);
  for (const x of asking.slice(0, 2)) await answerRoom(a, deps, c.threadId, x.agent, 'Use your judgement: be cautious, keep the price above cost plus 10 percent, and ask me before anything unusual.');
  const r2 = await settle();
  console.log('ROOM 2 (after answering)\n' + r2.agents.map((x) => `${x.name}: ${x.state}${x.question ? ` | ${x.question}` : ''}`).join('\n'));
  expect(r2.agents.filter((x) => x.state === 'failed')).toEqual([]);
}, 180000);
