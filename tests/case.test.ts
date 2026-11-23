import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import { memoryBlock, memoryOf } from '../agents/own-memory.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import { caseTools, sweepCases } from '../chat/case.ts';
import { createClient } from '../chat/clients.ts';
import type { Jev } from '../decisions/jev.ts';
import { allowPrivacy, appDb, disciplined, org } from './helpers.ts';
import { storage } from './fixtures.ts';

// The swarm: the Admin proposes, the colleagues named in the plan debate it until they agree, each does and checks its own part, they report back and discuss, and each keeps its own memory.
// The model is a script here; what the platform enforces (order, who is called, what is posted, what is remembered) is what these tests show.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: {} }; } } });
type A = Awaited<ReturnType<typeof org>>['actor'];
const call = (name: string, args: object, content = ''): ModelTurn => ({ content, toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });
const say = (o: object): ModelTurn => ({ content: JSON.stringify(o), toolCalls: [] });
const mail = (a: A, threadId: string, text = 'Could you tell us your prices?') => a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, thread_id: threadId, agent: null, content: `New email from Acme <acme@client.example.test>\nSubject: Prices\n\n${text}` });
const idle = async (a: A) => { for (let i = 0; i < 150 && ((await a.dal.find<{ status: string }>('agent_tasks')).some((t) => t.status === 'queued' || t.status === 'running') || !(await a.dal.find('audit_log', { action: 'swarm.done' })).length); i++) await new Promise((r) => setTimeout(r, 100)); };
const chat = async (a: A, threadId: string) => (await a.dal.find<{ seq: number | string; agent: string | null; content: string }>('chat_messages', { thread_id: threadId })).filter((m) => m.agent).sort((x, y) => Number(x.seq) - Number(y.seq)).map((m) => `${m.agent}: ${m.content}`).join('\n');

// One script for the whole team. A single model call is a "voice" (no tools) or a job (with tools); voices say which step they are on.
function team(seen: { systems: string[] } = { systems: [] }, plan?: object): TeamDeps {
  let researchDebates = 0;
  const raw: Brain = async (req: { system: string; messages: ChatMsg[]; tools: unknown[] }) => {
    const who = /^You are the (.*?)(?:,| of a business)/.exec(req.system)?.[1] ?? '';
    const last = String((req.messages.at(-1) as { content: string }).content);
    seen.systems.push(`${who}|${req.system}`);
    if (req.tools.length) return call('report', { summary: who.startsWith('Research') ? 'Acme is a small buyer; nothing public.' : 'A price needs a supplier cost, which is not on record.' });
    const step = /^Step (\w+)\./.exec(last)?.[1];
    if (step === 'PLAN' && plan) return say(plan);
    if (step === 'PLAN') return say({ note: 'We need to know who Acme is and what to charge.', tasks: [{ agent: 'research', task: 'Find out who Acme is' }, { agent: 'sales', task: 'Work out a price for Acme' }, { agent: 'builder', task: 'Not a valid colleague for tasks' }], needs_person: '' });
    if (step === 'DEBATE') return who.startsWith('Research') && researchDebates++ === 0 ? say({ stance: 'object', say: 'A public lookup is pointless for a test domain.', change: 'Check our own records only.' }) : say({ stance: 'agree', say: 'This is right for my part.' });
    if (step === 'REVISE') return say({ note: 'Research will only check our own records.', tasks: [{ agent: 'research', task: 'Check our records for Acme' }, { agent: 'sales', task: 'Work out a price for Acme' }] });
    if (step === 'CHECK') return who.startsWith('Sales') ? say({ ok: false, gaps: 'No supplier cost on record.' }) : say({ ok: true, gaps: '' });
    if (step === 'DECIDE') return say({ summary: 'Acme is small; a price needs the supplier cost.', next: [], needs_person: 'Please give the supplier cost for item-one.' });
    if (step === 'DISCUSS') return who.startsWith('Sales') ? say({ say: 'Agreed, the cost is the gap.' }) : say({ say: '' });
    if (step === 'REMEMBER') return say({ note: who.startsWith('Research') ? 'Acme uses a test domain; nothing public.' : 'Acme: price needs a supplier cost.' });
    if (step === 'OVERVIEW') return say({ overview: 'A small trading business with a few clients.', expansion: ['Offer a repeat-order plan to regular clients.'] });
    return say({});
  };
  return { brain: async (req) => disciplined(await raw(req as never), req.messages), st: storage(), jev };
}

test('client mail starts the swarm: plan, debate to agreement, each does and checks its own part, report back, discuss, and a question for the person', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await mail(a, c.threadId);
  const deps = team();
  expect(await sweepCases(a.dal, deps)).toBe(1);
  await idle(a);
  const all = await chat(a, c.threadId);
  const at = (needle: string, from = 0) => { const i = all.indexOf(needle, from); expect(i, needle).toBeGreaterThan(-1); return i; };
  let p = at('admin: thinking');
  expect(all).not.toContain('Not a valid colleague'); // only real colleagues are called; the builder is not named for this
  expect(all).toContain('A public lookup is pointless'); // the colleagues' words are shown too (founder, 21 Nov 2026): thoughts and talk in the chat, states on the helper cards
  p = at('research: talking:admin', p); // the debate: research objects
  p = at('admin: thinking', p); // the Admin revises
  p = at('research: doing:Check our records for Acme', p);
  at('research: done', p); // research and sales run side by side, so only each one's own order is fixed
  p = at('sales: doing:Work out a price for Acme', p);
  p = at('sales: stuck:No supplier cost on record.', p); // each agent does its own checking, and an honest state when it is not right
  p = at('admin: Acme is small', p);
  p = at('admin: I need you on this: Please give the supplier cost', p);
  at('admin: A few ideas for growth', p);
  expect(await sweepCases(a.dal, deps)).toBe(0); // the same mail is not worked twice
});

test('each colleague keeps its own memory, the Admin keeps an overview of the business, and a colleague is given only its own', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await mail(a, c.threadId);
  const seen = { systems: [] as string[] };
  const deps = team(seen);
  await sweepCases(a.dal, deps);
  await idle(a);
  expect((await memoryOf(a.dal, 'research')).notes.map((n) => n.text)).toEqual(['Acme uses a test domain; nothing public.']);
  expect((await memoryOf(a.dal, 'sales')).notes.map((n) => n.text)).toEqual(['Acme: price needs a supplier cost.']);
  expect((await memoryOf(a.dal, 'admin')).overview).toContain('small trading business');
  expect((await memoryOf(a.dal, 'research')).overview).toBe(''); // only the Admin keeps the overview
  expect(await memoryBlock(a.dal, 'sales')).not.toContain('test domain'); // nobody reads another colleague's memory as its own
  // The next job a colleague does starts with its own memory in front of it.
  seen.systems.length = 0;
  await runTask(a, deps, await startTask(a, 'research', 'Look at Acme again'));
  const mine = seen.systems.find((s) => s.startsWith('Research'))!;
  expect(mine).toContain('Your own memory');
  expect(mine).toContain('Acme uses a test domain');
  expect(mine).not.toContain('price needs a supplier cost');
});

// Founder, 23 Nov 2026: colleagues talk like people: nobody is given the same piece twice, and each remembers the talk it had with the others.
test('the same piece is never handed to two colleagues in other words, and each colleague remembers what it said and was told', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await mail(a, c.threadId);
  const dup = { note: 'Find out about Acme.', tasks: [{ agent: 'research', task: 'Find out who Acme is and what they usually buy' }, { agent: 'sales', task: 'Find out who Acme is and what they usually buy.' }], needs_person: '' };
  await sweepCases(a.dal, team({ systems: [] }, dup));
  await idle(a);
  const all = await chat(a, c.threadId);
  expect(all).toContain('research: doing:'); expect(all).not.toContain('sales: doing:'); // the second wording of the same piece is dropped
  const research = (await memoryOf(a.dal, 'research')).talks.map((t) => t.text).join(' | ');
  expect(research).toContain('I told Admin agent'); expect(research).toContain('Admin agent told the team'); // its side of the talk
  expect(await memoryBlock(a.dal, 'research')).toContain('What you talked over with your colleagues');
  expect((await memoryOf(a.dal, 'sales')).talks).toEqual([]); // it was given nothing and said nothing: nothing is made up
});

test('a client added by hand starts the swarm too, but only while the chat is new; an old chat with no new mail is left alone', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  expect(await sweepCases(a.dal, team(), new Date(Date.now() + 2 * 86_400_000))).toBe(0);
  expect(await sweepCases(a.dal, team())).toBe(1);
  await idle(a);
  expect(await chat(a, c.threadId)).toContain("admin: Acme is in. I'm pulling the team in");
  expect(await sweepCases(a.dal, team())).toBe(0);
});

test('the helpers can prepare the next step but nothing else, and the runner really runs the tool', async () => {
  expect(caseTools({} as never, null, {})).toEqual([]);
  expect(caseTools({} as never, 'x', {}).map((t) => t.spec.name)).toEqual(['prepare_preview', 'open_client']);
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const raw: Brain = async (req: { system: string; messages: ChatMsg[] }) => req.messages.filter((m) => m.role === 'assistant').length === 0 ? call('prepare_preview', { kind: 'confirmation' }) : call('report', { summary: 'Prepared what I could.' });
  const deps: TeamDeps = { brain: async (req) => disciplined(await raw(req), req.messages), st: storage(), jev, extra: (x, th) => caseTools(x, th, {}) };
  const t = await runTask(a, deps, await startTask(a, 'sales', 'Prepare the confirmation', { threadId: c.threadId }));
  expect(t.status).toBe('done');
  const tool = (await a.dal.find<{ transcript: { role: string; content: string }[] }>('agent_tasks', { id: t.id }))[0].transcript.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  expect(tool).toContain('A preview is now waiting');
  expect(tool).not.toContain('not available');
});

test('a coordinator does not wait for ever on a slow colleague: it carries on and the late result still appears in the chat', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  let adminSaw = '';
  const raw: Brain = async (req: { system: string; messages: ChatMsg[] }) => {
    const turn = req.messages.filter((m) => m.role === 'assistant').length;
    if (req.system.startsWith('You are the Admin')) {
      if (turn === 0) return call('delegate', { agent: 'research', goal: 'Find out who Acme is' });
      adminSaw = JSON.stringify(req.messages.at(-1));
      return call('report', { summary: 'Went on without Research, which is still pending.' });
    }
    await new Promise((r) => setTimeout(r, 600)); // a slow browser job
    return call('report', { summary: 'Acme is a small buyer.' });
  };
  const deps: TeamDeps = { brain: async (req) => disciplined(await raw(req), req.messages), st: storage(), jev, delegateWaitMs: 100 };
  const admin = await runTask(a, deps, await startTask(a, 'admin', 'Get Acme ready', { threadId: c.threadId, context: 'Case: test' }));
  expect(admin.status).toBe('done');
  expect(adminSaw).toContain('still working on this');
  for (let i = 0; i < 60 && !(await chat(a, c.threadId)).includes('(Late result)'); i++) await new Promise((r) => setTimeout(r, 100));
  expect(await chat(a, c.threadId)).toContain('research: (Late result) Finished. Acme is a small buyer.');
});

// A small script for the next two tests: the Admin plans research then sales (sales needs research first); everyone agrees; jobs report; the Admin closes.
function ordered(o: { slowResearchMs?: number; wait?: number; shape?: string } = {}, seen: { goals: string[] } = { goals: [] }): TeamDeps {
  const raw: Brain = async (req: { system: string; messages: ChatMsg[]; tools: unknown[] }) => {
    const who = /^You are the (.*?)(?:,| of a business)/.exec(req.system)?.[1] ?? '';
    const first = String((req.messages[0] as { content: string }).content), last = String((req.messages.at(-1) as { content: string }).content);
    if (req.tools.length) {
      seen.goals.push(`${who}|${first}`);
      if (who.startsWith('Research') && o.slowResearchMs) await new Promise((r) => setTimeout(r, o.slowResearchMs));
      return call('report', { summary: who.startsWith('Research') ? 'Acme is a small buyer.' : 'A price was worked out.' });
    }
    const step = /^Step (\w+)\./.exec(last)?.[1];
    if (step === 'PLAN') return say({ note: 'Research first, then a price.', shape: o.shape, tasks: [{ agent: 'research', task: 'Find out who Acme is' }, { agent: 'sales', task: 'Work out a price for Acme', after: ['research'] }] });
    if (step === 'DEBATE') return say({ stance: 'agree', say: 'Good order.' });
    if (step === 'CHECK') return say({ ok: true, gaps: '' });
    if (step === 'DECIDE') return say({ summary: 'Done.', next: [], needs_person: '' });
    return say({});
  };
  return { brain: async (req) => disciplined(await raw(req as never), req.messages), st: storage(), jev, delegateWaitMs: o.wait };
}

test('a task that needs a colleague\'s result waits for it and is given what it found', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await mail(a, c.threadId);
  const seen = { goals: [] as string[] };
  await sweepCases(a.dal, ordered({}, seen));
  await idle(a);
  const all = await chat(a, c.threadId);
  expect(all.indexOf('research: done')).toBeGreaterThan(-1);
  expect(all.indexOf('research: done')).toBeLessThan(all.indexOf('sales: doing:Work out a price for Acme')); // sales did not start until research was in
  expect(await a.dal.find('moves')).toHaveLength(2); // each piece of the client's case is a move whose result the platform will check
  expect(seen.goals.find((g) => g.startsWith('Sales'))).toContain('Acme is a small buyer.'); // and it was handed what research found
});

test('one slow colleague does not hold the round up: the team carries on and the late result still appears in the chat', async () => {
  const a = (await org(await appDb())).actor;
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await mail(a, c.threadId);
  await sweepCases(a.dal, ordered({ slowResearchMs: 700, wait: 150 }));
  await idle(a);
  for (let i = 0; i < 60 && !(await chat(a, c.threadId)).includes('research: Acme is a small buyer.'); i++) await new Promise((r) => setTimeout(r, 100));
  const all = await chat(a, c.threadId);
  expect(all).toContain('research: doing:still working, will post when done');
  expect(all.indexOf('admin: Done.')).toBeGreaterThan(-1);
  expect(all.indexOf('admin: Done.')).toBeLessThan(all.indexOf('research: Acme is a small buyer.')); // the Admin reported before research finished
  expect(all).toContain('research: Acme is a small buyer.'); // and research's result still came
});

test('open_client opens a client only from details a person wrote in this chat, and refuses a guessed address or a second one', async () => {
  const a = (await org(await appDb())).actor;
  const open = (threadId: string) => caseTools(a, threadId, {}).find((t) => t.spec.name === 'open_client')!;
  const { newThread } = await import('../chat/chat.ts');
  const t = await newThread(a, { title: 'New chat', agent: null });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: a.profileId, thread_id: t, agent: null, content: 'i have a new client Forward Freight, you can reach them at ops@forward.example.test' });
  expect(await open(t).run({ name: 'Forward Freight', email: 'guess@forward.example.test' })).toContain('not in anything a person');
  expect(await open(t).run({ name: 'Forward Freight', email: 'not-an-address' })).toContain('real email address');
  expect((await a.dal.find<{ client_id: string | null }>('chat_threads', { id: t }))[0].client_id).toBeNull(); // nothing was opened
  expect(await open(t).run({ name: 'Forward Freight', email: 'OPS@forward.example.test' })).toContain('Opened Forward Freight');
  const [th] = await a.dal.find<{ client_id: string | null }>('chat_threads', { id: t });
  expect(th.client_id).not.toBeNull(); // the chat is now their session
  expect((await a.dal.find<{ name: string; email: string }>('counterparties', { id: th.client_id! }))[0]).toMatchObject({ name: 'Forward Freight', email: 'ops@forward.example.test' });
  expect(await open(t).run({ name: 'Forward Freight', email: 'ops@forward.example.test' })).toContain('already belongs to a client');
  expect((await a.dal.find('audit_log', { action: 'client.opened_by_helper' })).length).toBe(1);
});

test('search_filing: a helper finds records, cites what the search showed, and cannot cite what it did not see', async () => {
  const a = (await org(await appDb())).actor;
  const sup = randomUUID(), price = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: null, terms: {} });
  await a.dal.insert('prices', { id: price, counterparty_id: sup, item: 'item-one', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  let shown = '';
  const run = async (cite: string) => {
    const raw: Brain = async (req: { messages: ChatMsg[] }) => {
      const turn = req.messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) return call('search_filing', { text: 'item-one', kinds: ['price'] });
      shown = JSON.stringify(req.messages.filter((m) => m.role === 'tool'));
      return call('report', { summary: 'Item-one costs 4 USD per unit.', evidence: [{ ref: cite, note: 'the price on file' }] });
    };
    const deps: TeamDeps = { brain: async (req) => disciplined(await raw(req), req.messages), st: storage(), jev };
    return runTask(a, deps, await startTask(a, 'sales', 'What does item-one cost?'));
  };
  const good = await run(`price:${price}`);
  expect(shown).toContain(`[price:${price}] item-one from Supplier Alpha: 4 USD per unit`);
  expect(good.status).toBe('done');
  expect(good.result!.evidence.map((e) => e.ref)).toEqual([`price:${price}`]); // the platform accepts a source the search showed
  const bad = await run('price:00000000-0000-0000-0000-000000000000');
  expect(JSON.stringify(bad.result)).not.toContain('"ref":"price:00000000'); // a source it was never shown is not accepted
});

test('the Admin chooses how the team works: "direct" hands out the pieces with no debate, and a group (the default) debates first', async () => {
  const run = async (shape?: string) => {
    const a = (await org(await appDb())).actor;
    const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
    await mail(a, c.threadId);
    await sweepCases(a.dal, ordered({ shape }));
    await idle(a);
    return chat(a, c.threadId);
  };
  const direct = await run('direct'), group = await run();
  expect(direct).not.toContain('Good order.'); // nobody was asked to debate
  expect(direct).toContain('sales: doing:Work out a price for Acme'); // the work still happened, in order
  expect(group).toContain('sales: talking:admin'); // the group debated: each colleague answered the Admin
});

test('a planning call that fails once is tried again; one that keeps failing is said plainly, never silence', async () => {
  const { CutOffError } = await import('../agents/llm.ts');
  const run = async (breakPlan: (n: number, maxTokens: number) => 'throw' | 'cutoff' | 'junk' | null) => {
    const a = (await org(await appDb())).actor;
    const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
    await mail(a, c.threadId);
    const deps = team();
    const inner = deps.brain; let plans = 0, decides = 0;
    deps.brain = async (req) => {
      const last = String((req.messages.at(-1) as { content: string }).content);
      if (/^Step PLAN\./.test(last)) { const how = breakPlan(++plans, req.maxTokens); if (how === 'throw') throw new Error('network'); if (how === 'junk') return { content: 'sorry, no json', toolCalls: [] }; }
      if (/^Step DECIDE\./.test(last) && ++decides === 1 && req.maxTokens < 6000) throw new CutOffError('the model ran out of room'); // the first, small allowance is used up thinking
      return inner(req);
    };
    expect(await sweepCases(a.dal, deps)).toBe(1);
    await idle(a);
    return { all: await chat(a, c.threadId), failed: await a.dal.find('audit_log', { action: 'swarm.plan_failed' }) };
  };
  const once = await run((n) => (n === 1 ? 'throw' : null));
  expect(once.failed.length).toBe(0);
  expect(once.all).toContain('admin: I need you on this: Please give the supplier cost'); // the retry worked, and so did the DECIDE retry with more room
  const never = await run(() => 'throw');
  expect(never.failed.length).toBe(1);
  expect(never.all).toContain('I could not work out a plan just now');
});
