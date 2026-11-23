import { randomUUID } from 'node:crypto';
import { approve, edit } from '../approvals/approvals.ts';
import { expect, test } from 'vitest';
import { messages } from '../chat/chat.ts';
import { sweepAutopilot, setAutopilot } from '../chat/autopilot.ts';
import { answerRoom, closeRoom, endRoom, openRoom, roomOf, roomsAsking } from '../chat/briefroom.ts';
import { activeBrief, answeredSince, briefingBlock, briefingsWaiting, endBriefings, raiseBriefing } from '../chat/briefing.ts';
import { memoryOf } from '../agents/own-memory.ts';
import { createClient } from '../chat/clients.ts';
import { deleteSession, newThread } from '../chat/chat.ts';
import { sweepCases } from '../chat/case.ts';
import { prepareQuote, type QuoteParser } from '../chat/session.ts';
import { setFlag } from '../config/flags.ts';
import { appDb, org } from './helpers.ts';

// A briefing: one card with everything the team needs for a long goal. Once answered it is the team's brief, and it can let kinds of work go without "Do it", within its limit and its days.
const parse: QuoteParser = async () => ({ lines: [{ item: 'WIDGET-A', quantity: 100, markup: 0.2 }] });
const later = new Date(Date.now() + 3_600_000);

async function setup() {
  const db = await appDb(); const a = (await org(db)).actor;
  const sup = randomUUID();
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 's@alpha.example.test', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  await setFlag(a.dal, 'third_party_send', true, a.profileId);
  await setAutopilot(a, true);
  return a;
}
const card = async (a: Awaited<ReturnType<typeof setup>>, thread: string, o: { allow?: string[]; limit?: number; days?: number } = {}) => {
  const id = (await raiseBriefing(a.dal, thread, { scope: 'goal', goal: 'Win this order', days: o.days ?? 7, allow: o.allow ?? ['quote'], limit: o.limit ?? 0, questions: [{ key: 'deadline', ask: 'When must it be delivered?', default: 'End of the month' }] }))!;
  return id;
};
const quoteCard = async (a: Awaited<ReturnType<typeof setup>>, thread: string) => { await prepareQuote(a, parse, thread, 'quote 100 WIDGET-A at 20%'); return [...(await messages(a, thread))].reverse().find((m) => m.approval_id)!.approval_id!; };
const status = async (a: Awaited<ReturnType<typeof setup>>, id: string) => (await a.dal.find<{ status: string }>('approvals', { id }))[0].status;

test('one briefing at a time; once answered, the team reads it and the Workspace pulses until then', async () => {
  const a = await setup(), c = await createClient(a, 'Ann', { email: 'ann@client.example.test' });
  expect(await briefingBlock(a.dal, c.threadId)).toContain('No briefing is in force');
  const id = await card(a, c.threadId);
  expect(await raiseBriefing(a.dal, c.threadId, { scope: 'mini', goal: 'x', questions: [{ key: 'a', ask: 'Another?' }] })).toBeNull(); // never two at once
  expect(await briefingsWaiting(a.dal)).toBe(1);
  expect(await activeBrief(a.dal, c.threadId)).toBeUndefined(); // not answered yet: nothing is granted
  await approve(a, id); // one tap: the suggested answers
  expect(await briefingsWaiting(a.dal)).toBe(0);
  const text = await briefingBlock(a.dal, c.threadId);
  expect(text).toContain('Win this order'); expect(text).toContain('When must it be delivered? End of the month');
  expect(await answeredSince(a.dal, c.threadId, 0)).toContain('Win this order'); // the team goes back to work on it
  expect(await answeredSince(a.dal, c.threadId, Date.now() + 60_000)).toBeNull();
  expect(await endBriefings(a, c.threadId)).toBe(1); // Stop: it grants nothing from now on
  expect(await activeBrief(a.dal, c.threadId)).toBeUndefined();
});

test('a briefing can let a quote go by itself, only under its limit, only for its days, and only for that chat', async () => {
  const a = await setup(), c = await createClient(a, 'Ann', { email: 'ann@client.example.test' }), d = await createClient(a, 'Bo', { email: 'bo@client.example.test' });
  await (await import('../agents/sales.ts')).setMarginThreshold(a, 0.1); // a quote only goes by itself with a known margin at or above the minimum
  const q = await quoteCard(a, c.threadId), r = await quoteCard(a, d.threadId); // each quote is 480 USD
  expect(await sweepAutopilot(a.dal, later)).toBe(0); // no briefing: a quote waits
  const cb = await card(a, c.threadId, { allow: ['quote'], limit: 100 }); await approve(a, cb); // over its limit
  expect(await sweepAutopilot(a.dal, later)).toBe(0); expect(await status(a, q)).toBe('pending');
  const db = await card(a, d.threadId, { allow: ['quote', 'reminder'], limit: 0 }); await approve(a, db); // money kind, no limit given: stays with a person
  expect(await sweepAutopilot(a.dal, later)).toBe(0);
  const e = await createClient(a, 'Cy', { email: 'cy@client.example.test' }), s = await quoteCard(a, e.threadId);
  const eb = await card(a, e.threadId, { allow: ['quote'], limit: 1000 });
  await edit(a, eb, { goal: 'Win this order', days: 7, allow: 'quote', limit_per_item: 1000, deadline: 'Friday' }); // the person edits and accepts
  expect(await sweepAutopilot(a.dal, new Date())).toBe(0); // held a few minutes first, as ever
  expect(await sweepAutopilot(a.dal, later)).toBe(1);
  expect(await status(a, s)).toBe('approved'); expect(await status(a, r)).toBe('pending');
  expect((await a.dal.find<{ after: { brief?: boolean } }>('audit_log', { action: 'autopilot.done' }))[0].after.brief).toBe(true);
  expect(await activeBrief(a.dal, e.threadId, new Date(Date.now() + 8 * 86_400_000))).toBeUndefined(); // past its days it grants nothing
});

// The team's side: a long goal starts with ONE briefing and no work; once the person answers, the sweep sends the team back to the goal, and the helpers are shown what was answered.
const settle = async (a: Awaited<ReturnType<typeof setup>>, thread: string) => { for (let i = 0; i < 100; i++) { const r = await roomOf(a, thread); if (r.agents.every((x) => x.state !== 'working')) return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('the room never settled'); };
test('the Admin opens the briefing room before a long goal, does no work until it is answered, and then the team goes back to it', async () => {
  const a = await setup(), c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, thread_id: c.threadId, agent: null, content: 'New email from Acme <acme@client.example.test>\nSubject: A standing order\n\nWe want 100 a month for a year.' });
  const systems: string[] = [];
  let planned = 0;
  const deps = { jev: undefined, st: undefined, brain: async (req: { system: string; messages: { content: unknown }[]; tools: unknown[] }) => {
    systems.push(req.system);
    const step = /^Step (\w+)\./.exec(String(req.messages.at(-1)!.content))?.[1];
    const say = (o: object) => ({ content: JSON.stringify(o), toolCalls: [] });
    if (step === 'PLAN') return planned++ === 0 ? say({ note: 'long goal', shape: 'direct', briefing: { goal: 'A standing order for a year', days: 30, questions: [{ ask: 'Which supplier?', default: 'Alpha' }, { ask: 'Payment terms?', default: '30 days' }], allow: ['reminder', 'reply', 'nonsense'], limit: 0 }, tasks: [{ agent: 'research', task: 'This must not run before the briefing' }] }) : say({ note: 'go', shape: 'direct', tasks: [] });
    return say({});
  } };
  expect(await sweepCases(a.dal, deps as never)).toBe(1);
  for (let i = 0; i < 100 && !(await a.dal.find('audit_log', { action: 'swarm.done' })).length; i++) await new Promise((r) => setTimeout(r, 100));
  const room = await settle(a, c.threadId);
  expect(room).toMatchObject({ open: true, goal: 'A standing order for a year' });
  const admin = room.agents.find((x) => x.agent === 'admin')!;
  expect(admin.state).toBe('asking'); expect(admin.question).toContain('Which supplier?'); expect(admin.question).toContain('reminder'); expect(admin.question).not.toContain('nonsense'); // only kinds that can be granted
  expect(room.agents.filter((x) => x.state === 'clear')).toHaveLength(5); // the others read the goal and have nothing to ask
  expect(await roomsAsking(a)).toMatchObject([{ id: c.threadId }]); // the tab pulses and the bell lists it
  expect(await a.dal.find('agent_tasks', { agent: 'research' })).toEqual([]); // nothing ran
  expect(await sweepCases(a.dal, deps as never)).toBe(0); // still waiting for the person
  await answerRoom(a, deps as never, c.threadId, 'admin', 'Alpha, 30 days');
  await settle(a, c.threadId);
  expect(await endRoom(a, c.threadId, { allow: ['reminder'], limit: 0, days: 30 })).toBe(true);
  expect(await roomsAsking(a)).toEqual([]);
  expect(await sweepCases(a.dal, deps as never)).toBe(1); // answered: back to the goal
  for (let i = 0; i < 100 && (await a.dal.find('audit_log', { action: 'swarm.done' })).length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  expect(systems.at(-1)).toContain('Alpha, 30 days'); // the helpers are shown what was answered
});

// Founder, 23 Nov 2026: the room does not ask for every permission again, and tapping a helper briefs it on its own.
test('the room remembers last time\'s permissions, and a helper can be briefed on its own', async () => {
  const a = await setup(), c = await createClient(a, 'Ann', { email: 'ann@client.example.test' }), c2 = await createClient(a, 'Bob', { email: 'bob@client.example.test' });
  const said: string[] = [];
  const brain = async (req: { system: string; messages: { content: unknown }[] }) => {
    const who = /^You are the (.*?)(?:,| of a business)/.exec(req.system)?.[1] ?? '';
    if (who.startsWith('Sales')) said.push(String(req.messages.at(-1)!.content));
    return { content: '{"ask":""}', toolCalls: [] };
  };
  const deps = { brain, st: undefined, jev: undefined } as never;
  await openRoom(a, deps, c.threadId, 'First goal');
  expect((await settle(a, c.threadId)).grant).toBeNull(); // the very first time nothing is remembered
  expect(await endRoom(a, c.threadId, { allow: ['reminder', 'followup'], limit: 50, days: 5 })).toBe(true);
  await openRoom(a, deps, c2.threadId, 'Second goal');
  expect((await settle(a, c2.threadId)).grant).toEqual({ allow: ['reminder', 'followup'], limit: 50, days: 5 }); // the next briefing starts from it
  await answerRoom(a, deps, c2.threadId, 'sales', 'Offer free delivery above 500.'); // a helper that is clear can still be briefed on its own
  const r = await settle(a, c2.threadId);
  expect(r.agents.find((x) => x.agent === 'sales')!.state).toBe('clear');
  expect(said.at(-1)).toContain('The owner briefed the Sales and service agent alone: '); // it read it again
  expect((await memoryOf(a.dal, 'sales')).notes.map((n) => n.text).join()).toContain('free delivery'); // and keeps it
  expect(await endRoom(a, c2.threadId, { allow: [], limit: 0, days: 7 })).toBe(true);
  expect((await activeBrief(a.dal, c2.threadId))!.facts.flat().join(' ')).toContain('free delivery'); // it is part of the brief
});

// The briefing room: each helper either has a question (it pulses) or is clear (green); an answer gets a fresh look; ending makes the brief with the permissions the owner ticked.

test('the briefing room: helpers ask or are clear, an answer is read again, a helper that cannot be reached is never shown as clear, and ending makes the brief', async () => {
  const a = await setup(), c = await createClient(a, 'Ann', { email: 'ann@client.example.test' });
  const brain = async (req: { system: string; messages: { content: unknown }[] }) => {
    const who = /^You are the (.*?)(?:,| of a business)/.exec(req.system)?.[1] ?? '';
    if (who.startsWith('Accounting')) throw new Error('model down');
    const answered = String(req.messages.at(-1)!.content).includes('The owner answered');
    return { content: JSON.stringify(who.startsWith('Research') && !answered ? { ask: 'Which supplier should I price from? I suggest Alpha.' } : { ask: '' }), toolCalls: [] };
  };
  const deps = { brain, st: undefined, jev: undefined } as never;
  expect((await roomOf(a, c.threadId)).open).toBe(false);
  await openRoom(a, deps, c.threadId, 'Win the yearly order');
  const r1 = await settle(a, c.threadId);
  const state = (g: string) => r1.agents.find((x) => x.agent === g)!;
  expect(r1.goal).toBe('Win the yearly order');
  expect(state('research')).toMatchObject({ state: 'asking', question: expect.stringContaining('Alpha') });
  expect(state('sales').state).toBe('clear'); expect(state('accounting').state).toBe('failed'); // not reached: not green
  expect(r1.ready).toBe(false); expect(await endRoom(a, c.threadId, { allow: [], limit: 0, days: 7 })).toBe(false); // someone is still asking
  await answerRoom(a, deps, c.threadId, 'nobody', 'ignored'); // not a helper: nothing happens
  await answerRoom(a, deps, c.threadId, 'research', 'Alpha, please');
  const r2 = await settle(a, c.threadId);
  expect(r2.agents.find((x) => x.agent === 'research')!.state).toBe('clear'); expect(r2.ready).toBe(true);
  expect(await endRoom(a, c.threadId, { allow: ['reminder', 'nonsense'], limit: 0, days: 3 })).toBe(true);
  expect((await roomOf(a, c.threadId)).open).toBe(false);
  const brief = (await activeBrief(a.dal, c.threadId))!;
  expect(brief).toMatchObject({ goal: 'Win the yearly order', allow: ['reminder'] }); expect(brief.facts.flat().join(' ')).toContain('Alpha, please');
  expect(await briefingBlock(a.dal, c.threadId)).toContain('Alpha, please');
  await openRoom(a, deps, c.threadId, ''); await closeRoom(a, c.threadId); // Stop closes it without making a brief
  expect((await roomOf(a, c.threadId)).open).toBe(false);
});

test('a briefing with no client: the room works a typed goal, ending it sends the team to work, and a deleted session is hidden and stays quiet', async () => {
  const a = await setup(), systems: string[] = [];
  const deps = { jev: undefined, st: undefined, brain: async (req: { system: string; messages: { content: unknown }[] }) => { systems.push(req.system); const step = /^Step (\w+)\./.exec(String(req.messages.at(-1)!.content))?.[1]; return { content: JSON.stringify(step === 'PLAN' ? { note: 'go', shape: 'direct', tasks: [] } : { ask: '' }), toolCalls: [] }; } } as never;
  const id = await newThread(a, { title: 'Plan the autumn promotion', agent: null });
  await openRoom(a, deps, id, 'Plan the autumn promotion');
  await settle(a, id);
  expect(await sweepCases(a.dal, deps)).toBe(0); // no client and no answered briefing: left alone
  expect(await endRoom(a, id, { allow: [], limit: 0, days: 7 })).toBe(true);
  expect(await sweepCases(a.dal, deps)).toBe(1); // answered: the team goes to work on the goal
  for (let i = 0; i < 100 && !(await a.dal.find('audit_log', { action: 'swarm.done' })).length; i++) await new Promise((r) => setTimeout(r, 100));
  await deleteSession(a, id);
  expect((await a.dal.find<{ deleted_at: unknown }>('chat_threads', { id }))[0].deleted_at).toBeTruthy(); // hidden, not erased
  await expect(deleteSession(a, id)).rejects.toThrow(/does not exist/);
  // an employee who did not start it may not delete it
  const other = await newThread(a, { title: 'Another', agent: null });
  const employee = { ...a, role: 'employee', profileId: randomUUID() } as typeof a;
  await expect(deleteSession(employee, other)).rejects.toThrow(/Only an admin/);
});
