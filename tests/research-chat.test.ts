import { expect, test } from 'vitest';
import { agentChat } from '../agents/chat.ts';
import type { ModelTurn } from '../agents/llm.ts';
import { SPECS, type PortalService } from '../agents/team.ts';
import { messages, newThread } from '../chat/chat.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, disciplinedBrain, org } from './helpers.ts';

// "research agent pls help me find a list of bitcoin prices": the person got "I have started looking into it" and then nothing in the chat (the result went to a workspace nobody was looking at), and
// the helper had no browser to look with. Now: a job from a chat has that chat as its home, its result comes back there, and Research has a site tool (15 Nov 2026).
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.9 } } }; } } });
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}`, name, args: args as Record<string, unknown> }] });
const writer = { model: 'x', promptVersion: 'x', write: async () => 'ok' };
const wait = async (f: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('it never came'); };

test('Research has a tool to look at a website, and a job started from a chat posts its result (with the sources it really read) back into that chat', async () => {
  expect(SPECS.research.tools.map((t) => t.spec.name)).toContain('use_site');
  const db = await appDb(), { actor: a } = await org(db);
  const thread = await newThread(a, { title: 'Prices', agent: null });
  const asked: string[] = [];
  const portals: PortalService = {
    async list() { return []; }, async run() { throw new Error('unused'); }, async computer() { throw new Error('unused'); },
    async runSite(_a, req) { asked.push(req.url); return { text: 'The page lists Bitcoin at 91,000 USD today.', refs: [{ ref: 'portal_run:r1', note: 'the price page' }] }; },
  };
  let turn = 0;
  const brain = disciplinedBrain(async () => [
    call('use_site', { url: 'https://example.test/prices', goal: 'list bitcoin prices' }),
    call('report', { summary: 'Bitcoin was 91,000 USD on the page.', evidence: [{ ref: 'portal_run:r1', note: 'the price page' }] }),
  ][Math.min(turn++, 1)]);
  const reply = await agentChat(a, 'research', 'research agent pls help me find a list of bitcoin prices from this month', writer, [], { brain, st: storage(), jev, portals }, thread);
  expect(reply).toContain('I have started looking into'); expect(reply).toContain('post here what it found');
  await wait(async () => (await messages(a, thread)).some((m) => m.agent === 'research'));
  const posted = (await messages(a, thread)).filter((m) => m.agent === 'research');
  expect(posted).toHaveLength(1); expect(posted[0].content).toContain('Bitcoin was 91,000 USD'); expect(posted[0].content).toContain('portal_run:r1');
  expect(asked).toEqual(['https://example.test/prices']);
  expect(await a.dal.find('research_jobs')).toHaveLength(0); // not the old workspace path
});

test('when the browser is switched off the job says so in the chat instead of going quiet', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const thread = await newThread(a, { title: 'Prices', agent: null });
  const portals: PortalService = {
    async list() { return []; }, async run() { throw new Error('unused'); }, async computer() { throw new Error('unused'); },
    async runSite() { throw new Error('Using portals is switched off for your organisation. An admin can turn it on in Settings.'); },
  };
  let turn = 0;
  const brain = disciplinedBrain(async () => [
    call('use_site', { url: 'https://example.test/prices', goal: 'list bitcoin prices' }),
    call('report', { summary: 'I could not look: using portals is switched off. An admin can turn it on in Settings.', evidence: [] }),
  ][Math.min(turn++, 1)]);
  await agentChat(a, 'research', 'find bitcoin prices', writer, [], { brain, st: storage(), jev, portals }, thread);
  await wait(async () => (await messages(a, thread)).some((m) => m.agent === 'research'));
  expect((await messages(a, thread)).find((m) => m.agent === 'research')!.content).toContain('switched off');
});

test('while a helper is still working out what to do, the chat says so (it showed nothing at all before), and the screen panel says its screen opens when it uses a browser', async () => {
  const { jobsView, jobCards } = await import('../web/jobcards.ts');
  const { workingIn } = await import('../agents/history.ts');
  const db = await appDb(), { actor: a } = await org(db);
  const thread = await newThread(a, { title: 'Prices', agent: null });
  let release!: () => void; const gate = new Promise<void>((ok) => { release = ok; });
  const brain = disciplinedBrain(async () => { await gate; return call('report', { summary: 'Done.', evidence: [] }); });
  await agentChat(a, 'research', 'find bitcoin prices', writer, [], { brain, st: storage(), jev }, thread);
  await wait(async () => (await jobsView(a, thread)).some((j) => j.status === 'thinking')); // first waiting for a worker, then working it out
  const strips = await jobsView(a, thread);
  expect(strips).toHaveLength(1); expect(strips[0]).toMatchObject({ portal: 'agent:research', status: 'thinking', canStop: false });
  const html = jobCards({ lang: 'en', path: '/' } as never, thread, strips);
  expect(html).toContain('Research'); expect(html).toContain('Working it out'); expect(html).toContain('find bitcoin prices');
  expect((await workingIn(a, randomUuid()))).toEqual([]); // another chat shows nothing
  release();
  await wait(async () => (await workingIn(a, thread)).length === 0);
});
const randomUuid = () => crypto.randomUUID();
