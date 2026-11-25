import { afterEach, expect, test } from 'vitest';
import { createClient } from '../chat/clients.ts';
import { CHAT_PLAN_TOOLS } from '../agents/plan-tools.ts';
import { beginBusiness, bizThreadId, clientsOpen, ensureBizThread, ideaMode, planComplete, REQUIRED_PARTS, saveSection, setStage, switchToSurprise } from '../plan/plan.ts';
import { teamData } from '../web/clients.ts';
import { newThread, send } from '../chat/chat.ts';
import { surpriseGoal, SURPRISE_MATERIAL } from '../strategy/surprise.ts';
import { page } from '../web/pages.ts';
import { appDb, org } from './helpers.ts';

// Clients stays shut until the business page is filled in; "Surprise me" writes a plan from research, not from the owner's words (founder, 24 Nov 2026).
afterEach(() => { delete process.env.ONBOARDING_LOCK; });

test('the lock: a brand-new business is shut out of Clients until every required part is written; a business with clients, or running, never is; the host can leave it off', async () => {
  const a = (await org(await appDb())).actor;
  expect(await clientsOpen(a)).toBe(true); // off unless the host turns it on (npm start does)
  process.env.ONBOARDING_LOCK = '1';
  expect(await clientsOpen(a)).toBe(false);
  await beginBusiness(a, 'plan');
  for (const k of REQUIRED_PARTS.slice(0, -1)) await saveSection(a, { key: k, text: `A short, real sentence about ${k}.`, sources: ['chat_message:x'], by: 'test' });
  expect(await planComplete(a)).toBe(false); // one part still missing
  expect(await clientsOpen(a)).toBe(false);
  await saveSection(a, { key: 'next', text: 'Ask five neighbours what they would pay.', sources: ['chat_message:x'], by: 'test' });
  expect(await planComplete(a)).toBe(true);
  expect(await clientsOpen(a)).toBe(true);

  const b = (await org(await appDb(), 'b@x.test')).actor; // an incomplete My business disables Clients even when the business already has a client (24 Nov 2026)
  await createClient(b, 'Acme', { email: 'a@acme.test' });
  expect(await clientsOpen(b)).toBe(false);
});

test('a locked Clients tab is shown but cannot be clicked, and says why', async () => {
  const html = page({ lang: 'en', path: '/mybusiness', locked: true }, 'x', '<p>hi</p>', 'organisation');
  expect(html).toContain('class="locked" aria-disabled="true"'); expect(html).not.toContain('href="/chat"');
  expect(page({ lang: 'en', path: '/mybusiness' }, 'x', '<p>hi</p>', 'organisation')).toContain('href="/chat"');
});

test('"surprise me": the plan may be written from sources the helper read, with no words from the owner; "help me find one" still needs the owner first', async () => {
  const a = (await org(await appDb())).actor, b = (await org(await appDb(), 'b@x.test')).actor;
  await beginBusiness(a, 'surprise');
  const r = await saveSection(a, { key: 'customers', text: 'Small clinics that still book by phone.', sources: ['https://example.test/report'], by: 'agent:admin' });
  expect(r.ok).toBe(true);
  await beginBusiness(b, 'ideation');
  const refused = await saveSection(b, { key: 'customers', text: 'Small clinics that still book by phone.', sources: ['https://example.test/report'], by: 'agent:admin' });
  expect(refused.ok).toBe(false);
  await setStage(a, 'plan'); // after the owner picks it, the main parts are locked as before
  const again = await saveSection(a, { key: 'customers', text: 'Large hospitals with a booking desk.', sources: ['https://example.test/report'], by: 'agent:admin' });
  expect(again.ok).toBe(false);
});

test('the surprise job asks for research with page addresses, one obvious gap, every part filled, honesty about the evidence, and says plainly when no founder material was supplied', () => {
  const g = surpriseGoal('Malaysia');
  expect(g).toContain('Research'); expect(g).toContain('page address'); expect(g).toContain('most OBVIOUS gap'); expect(g).toContain('EVERY part'); expect(g).toContain('not promised to earn money');
  if (!SURPRISE_MATERIAL) expect(g).toContain('No extra material was supplied');
});

test('"Surprise me instead" swaps an idea-finding business over to the surprise way, only while the idea is not chosen', async () => {
  const a = (await org(await appDb())).actor;
  await beginBusiness(a, 'ideation');
  expect(await ideaMode(a)).toBe('ideation');
  await switchToSurprise(a);
  expect(await ideaMode(a)).toBe('surprise');
  expect((await a.dal.find('audit_log', { action: 'business.surprise_chosen' })).length).toBe(1);
  await setStage(a, 'plan');
  await expect(switchToSurprise(a)).rejects.toThrow(/already chosen/);
});

test('the Clients log never shows a question-with-buttons block raw; the words before it stay', async () => {
  const a = (await org(await appDb())).actor;
  const th = await newThread(a, { title: 'The team', agent: null });
  await a.dal.insert('chat_messages', { id: crypto.randomUUID(), role: 'agent', author: null, content: 'Happy to find you an idea. How much time can you give this?\n```choices\nHow much time can you give this?\n- 2 hours a week\n- 10 hours a week\n```', agent: 'admin', thread_id: th });
  const d = await teamData(a, { lang: 'en', path: '/chat' }, th);
  expect(d.log).toContain('How much time can you give this?'); expect(d.log).not.toContain('```'); // never the raw fence
  expect(d.log).toContain('<button name="text" value="2 hours a week">'); // the options are buttons that answer the question
  void send;
});

test('My business always has the Admin chat: made once, the idea stage starts, and a chosen stage is not overwritten', async () => {
  const a = (await org(await appDb())).actor, b = (await org(await appDb(), 'b@x.test')).actor;
  const id = await ensureBizThread(a);
  expect(await ensureBizThread(a)).toBe(id); expect(await bizThreadId(a)).toBe(id);
  expect(await ideaMode(a)).toBe('ideation');
  const msgs = await a.dal.find<{ content: string }>('chat_messages', { thread_id: id });
  expect(msgs).toHaveLength(1); expect(msgs[0].content).toContain('surprise me');
  await beginBusiness(b, 'plan'); await setStage(b, 'running');
  await ensureBizThread(b); // a business that already chose keeps its stage
  const { stageOf } = await import('../plan/plan.ts');
  expect(await stageOf(b)).toBe('running');
});

test('the Admin can start "surprise me" from the business page chat, once, and nowhere else', async () => {
  const a = (await org(await appDb())).actor, id = await ensureBizThread(a), tool = CHAT_PLAN_TOOLS.find((x) => x.spec.name === 'start_surprise')!;
  const ctx = (threadId: string | null) => ({ a, threadId, seen: new Set<string>(), calcs: [] }) as never;
  expect(await tool.run({}, ctx(null))).toMatch(/Not started/); // not in any other chat
  expect(await tool.run({}, ctx(id))).toMatch(/^Started/);
  expect(await ideaMode(a)).toBe('surprise');
  const jobs = await a.dal.find<{ agent: string; thread_id: string; goal: string }>('agent_tasks');
  expect(jobs).toHaveLength(1); expect(jobs[0]).toMatchObject({ agent: 'admin', thread_id: id }); expect(jobs[0].goal).toContain('Surprise me');
  expect(await tool.run({}, ctx(id))).toMatch(/Already working/); // never twice at once
  await setStage(a, 'plan');
  const b = (await org(await appDb(), 'b@x.test')).actor, bid = await ensureBizThread(b); await setStage(b, 'plan');
  expect(await CHAT_PLAN_TOOLS.find((x) => x.spec.name === 'start_surprise')!.run({}, { a: b, threadId: bid, seen: new Set(), calcs: [] } as never)).toMatch(/already chosen/); // only while the idea is not chosen
});

test('"surprise me" is started at once from the chat when it can be (not left for the next background pass), and its progress shows on the page', async () => {
  const a = (await org(await appDb())).actor, id = await ensureBizThread(a), tool = CHAT_PLAN_TOOLS.find((x) => x.spec.name === 'start_surprise')!;
  const calls: { agent: string; thread: string; context?: string }[] = [];
  const out = await tool.run({}, { a, threadId: id, seen: new Set(), calcs: [], start: async (agent: string, _goal: string, thread: string, context?: string) => { calls.push({ agent, thread, context }); } } as never);
  expect(out).toMatch(/^Started/); expect(calls).toEqual([{ agent: 'admin', thread: id, context: 'Case: surprise me' }]);
  const { postState } = await import('../agents/team.ts');
  await postState(a.dal, id, 'research', 'doing', 'market trends in Malaysia');
  const { bizView, myBusinessPage } = await import('../web/mybusiness.ts');
  const v = await bizView(a);
  expect(v.working).toEqual([{ agent: 'research', kind: 'doing', detail: 'market trends in Malaysia' }]);
  const html = myBusinessPage({ lang: 'en', path: '/mybusiness' }, v);
  expect(html).toContain('class="bz-work"'); expect(html).toContain('Research'); expect(html).toContain('market trends in Malaysia');
});
