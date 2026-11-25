import { expect, test } from 'vitest';
import { CHAT_PLAN_TOOLS, proposeDirectionChangeTool, updateBusinessPlanTool } from '../agents/plan-tools.ts';
import { startTask, type Ctx } from '../agents/team.ts';
import { approve, edit } from '../approvals/approvals.ts';
import { createClient } from '../chat/clients.ts';
import { currentPlan, planVersions, setStage, stageOf } from '../plan/plan.ts';
import { say } from '../strategy/strategy.ts';
import { appDb, org } from './helpers.ts';

type A = Awaited<ReturnType<typeof org>>['actor'];
const world = async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const th = await createClient(a, 'Plan Chat', { email: 'p@client.example.test' });
  await say(a, 'user', 'I want to help people nearby who have too many small jobs and no time. I have weekends free.', { threadId: th.threadId });
  return { a, thread: th.threadId };
};
const job = async (a: A, thread: string): Promise<Ctx> => {
  const id = await startTask(a, 'admin', 'Plan the business', { threadId: thread });
  return { a, deps: {} as never, task: { id, thread_id: thread } as never, depth: 0, seen: new Set<string>() } as Ctx;
};
const colleague = async (a: A, parent: string, agent: 'research' | 'marketing' | 'sales', summary: string) => {
  const id = await startTask(a, agent, `Judge it as ${agent}`, { parentId: parent });
  await a.dal.update('agent_tasks', { status: 'done', result: { summary, evidence: [] } }, { id });
};

test('a part of the plan must rest on words the person really wrote, or a record the helper read', async () => {
  const { a, thread } = await world();
  const c = await job(a, thread), run = (args: Record<string, unknown>) => updateBusinessPlanTool.run(args, c);
  expect(await run({ section: 'customers', text: 'People nearby who have no time.' })).toMatch(/Say what this rests on/);
  expect(await run({ section: 'customers', text: 'People nearby who have no time.', quotes: ['they are all rich and in London'] })).toMatch(/were not found in anything the person wrote/);
  expect(await run({ section: 'customers', text: 'People nearby who have no time.', basis: ['memory_item:x'] })).toMatch(/did not read/);
  expect(await run({ section: 'customers', text: 'People nearby who have no time.', quotes: ['help people nearby who have too many small jobs'] })).toMatch(/Saved/);
  const p = (await currentPlan(a))!;
  expect(p.v).toBe(1);
  expect(p.sections.customers!.sources[0]).toMatch(/^chat_message:/);
});

test('wording around the edges changes freely, but a direction part that is set cannot be changed by one helper', async () => {
  const { a, thread } = await world();
  const c = await job(a, thread), run = (args: Record<string, unknown>) => updateBusinessPlanTool.run({ quotes: ['too many small jobs and no time'], ...args }, c);
  expect(await run({ section: 'offer', text: 'A weekend helper for small jobs.' })).toMatch(/Saved/);
  expect(await run({ section: 'next', text: 'Ask five neighbours what they would pay.' })).toMatch(/Saved/);
  expect(await run({ section: 'next', text: 'Ask ten neighbours what they would pay.' })).toMatch(/Saved/); // a minor part: free
  const r = await run({ section: 'offer', text: 'A full-time cleaning company with staff.' });
  expect(r).toMatch(/Not saved.*never made by one helper.*propose_direction_change/);
  expect((await currentPlan(a))!.sections.offer!.text).toBe('A weekend helper for small jobs.');
  expect((await planVersions(a)).map((x) => x.v)).toEqual([1, 2, 3]); // every change a new version, nothing overwritten
});

test('ideation: no idea goes into the plan until the person has said enough about themselves; then the direction is free until they choose, and locked after', async () => {
  const { a, thread } = await world();
  expect(await stageOf(a)).toBe('plan');
  await setStage(a, 'ideation');
  const c = await job(a, thread);
  const idea = (text: string) => updateBusinessPlanTool.run({ section: 'offer', text, quotes: ['too many small jobs and no time'] }, c);
  expect(await idea('A weekend helper for small jobs.')).toMatch(/Not yet.*learn more about the person.*0 thing/);
  const said = ['I want to help people nearby', 'I have weekends free', 'too many small jobs', 'no time'];
  for (const [i, q] of said.entries()) {
    await say(a, 'user', `Fact ${i}: ${q} and more words`, { threadId: thread });
    expect(await updateBusinessPlanTool.run({ section: 'owner', text: `What I know so far, ${i + 1} things.`, quotes: [`Fact ${i}: ${q}`] }, c)).toMatch(/Saved/);
  }
  expect((await currentPlan(a))!.sections.owner!.sources).toHaveLength(4); // they accumulate
  expect(await idea('A weekend helper for small jobs.')).toMatch(/Saved/);
  expect(await idea('Small jobs, booked by phone.')).toMatch(/Saved/); // still exploring: free
  const { ideaChosen } = await import('../plan/plan.ts');
  await expect(ideaChosen(a)).rejects.toThrow(/not written down yet/);
  for (const [k, t] of [['summary', 'Help with small jobs near home.'], ['customers', 'People nearby with no time.'], ['problem', 'Small jobs pile up.']] as const) await updateBusinessPlanTool.run({ section: k, text: t, quotes: ['too many small jobs'] }, c);
  await ideaChosen(a);
  expect(await stageOf(a)).toBe('plan');
  expect(await idea('A big company.')).toMatch(/Not saved.*never made by one helper/);
});

test('a person starts on My business: the Admin speaks first in a chat of its own; a plan already there is not started over', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const { beginBusiness, OPENING, chosenStage } = await import('../plan/plan.ts');
  expect(await chosenStage(a)).toBeNull();
  const id = await beginBusiness(a, 'ideation');
  expect(await chosenStage(a)).toBe('ideation');
  const [m] = await a.dal.find<{ role: string; agent: string; content: string }>('chat_messages', { thread_id: id });
  expect(m).toMatchObject({ role: 'agent', agent: 'admin', content: OPENING.ideation });
  expect(m.content).toMatch(/one question at a time/);
  expect(m.content).toMatch(/cannot promise any business will earn money/);
  const [th] = await a.dal.find<{ agent: string }>('chat_threads', { id });
  expect(th.agent).toBe('admin');
});

test('the Admin in an idea-finding chat is told to lead, one question at a time, and carries the playbook; an ordinary business keeps its ordinary Admin', async () => {
  const { agentChat } = await import('../agents/chat.ts');
  const db = await appDb(), { actor: a } = await org(db);
  const seen: string[] = [];
  const writer = { model: 'x', promptVersion: 'x', write: async (system: string) => { seen.push(system); return 'ok'; } };
  await agentChat(a, 'admin', 'hello', writer);
  expect(seen[0]).not.toMatch(/IDEA-FINDING/);
  await setStage(a, 'ideation');
  await agentChat(a, 'admin', 'hello', writer);
  expect(seen[1]).toMatch(/ONE question at a time/);
  expect(seen[1]).toMatch(/Founder-market fit/);
  expect(seen[1]).toMatch(/Do not hand over an idea before you know them/);
  await setStage(a, 'plan');
  await agentChat(a, 'admin', 'hello', writer);
  expect(seen[2]).toMatch(/KEEPING THE BUSINESS PLAN/);
  expect(seen[2]).not.toMatch(/IDEA-FINDING/);
});

test('the Admin can start Research from a chat, which reports back there', async () => {
  const { a, thread } = await world();
  const t = CHAT_PLAN_TOOLS.find((x) => x.spec.name === 'start_research')!;
  expect(await t.run({ question: 'Who else sells weekend help for small jobs nearby, and at what price?' }, { a, threadId: thread, seen: new Set(), calcs: [] })).toMatch(/do not know the answer yet/);
  const [job] = await a.dal.find<{ agent: string; thread_id: string }>('agent_tasks', { agent: 'research' });
  expect(job.thread_id).toBe(thread);
});

test('a change of direction in a chat starts a team job; it never changes the plan itself', async () => {
  const { a, thread } = await world();
  const prop = CHAT_PLAN_TOOLS.find((t) => t.spec.name === 'propose_direction_change')!;
  const out = await prop.run({ section: 'offer', text: 'A full-time cleaning company with staff.', quotes: ['too many small jobs and no time'] }, { a, threadId: thread, seen: new Set(), calcs: [] });
  expect(out).toMatch(/plan has not changed/);
  const [t] = await a.dal.find<{ agent: string; goal: string; status: string }>('agent_tasks', { agent: 'admin' });
  expect(t.goal).toMatch(/Research, Marketing and Sales with delegate/);
  expect(await currentPlan(a)).toBeNull();
});

test('in the team job: no proposal until Research, Marketing and Sales have really reported; then a person decides, and only then does the plan change', async () => {
  const { a, thread } = await world();
  const set = await job(a, thread);
  await updateBusinessPlanTool.run({ section: 'offer', text: 'A weekend helper for small jobs.', quotes: ['too many small jobs and no time'] }, set);
  const c = await job(a, thread);
  const args = { section: 'offer', text: 'Small jobs, booked by phone, in the evenings.', recommendation: 'go', quotes: ['too many small jobs and no time'] };
  expect(await proposeDirectionChangeTool.run(args, c)).toMatch(/have not reported.*research, marketing, sales/);
  await colleague(a, c.task.id, 'research', 'Nearby demand is real; two competitors charge more.');
  await colleague(a, c.task.id, 'marketing', 'Evenings fit the channels people use.');
  expect(await proposeDirectionChangeTool.run(args, c)).toMatch(/have not reported.*sales/);
  await colleague(a, c.task.id, 'sales', 'Three neighbours said they would pay.');
  expect(await proposeDirectionChangeTool.run(args, c)).toMatch(/^Proposed/);
  const [prop] = await a.dal.find<{ approval_id: string; content: { views: string[] } }>('agent_outputs', { kind: 'direction_proposal' });
  expect(prop.content.views.join(' ')).toMatch(/Research: Nearby demand.*Sales: Three neighbours/); // written by the platform from their jobs
  expect((await currentPlan(a))!.sections.offer!.text).toBe('A weekend helper for small jobs.'); // not yet
  await edit(a, prop.approval_id, { text: 'Small jobs, booked by phone, in the evenings and on weekends.' });
  const p = (await currentPlan(a))!;
  expect(p.sections.offer!.text).toBe('Small jobs, booked by phone, in the evenings and on weekends.');
  expect(p.sections.offer!.sources.some((s) => s === `approval:${prop.approval_id}`)).toBe(true);
  expect((await a.dal.find('audit_log', { action: 'plan.changed' })).length).toBe(2);
});

test('a proposal that is turned down changes nothing', async () => {
  const { a, thread } = await world();
  const set = await job(a, thread);
  await updateBusinessPlanTool.run({ section: 'earns', text: 'A small fee per job.', quotes: ['too many small jobs and no time'] }, set);
  const c = await job(a, thread);
  for (const g of ['research', 'marketing', 'sales'] as const) await colleague(a, c.task.id, g, `${g} view`);
  await proposeDirectionChangeTool.run({ section: 'earns', text: 'A monthly subscription for each home.', recommendation: 'modify', quotes: ['too many small jobs and no time'] }, c);
  const [prop] = await a.dal.find<{ approval_id: string }>('agent_outputs', { kind: 'direction_proposal' });
  const { reject } = await import('../approvals/approvals.ts');
  await reject(a, prop.approval_id, 'not now');
  expect((await currentPlan(a))!.sections.earns!.text).toBe('A small fee per job.');
  void approve;
});

test('a message that may change the direction is flagged to the Admin by Jev; a detail, an unsure Jev and the exploring stage are not', async () => {
  const { directionNote, DIRECTION_NOTE } = await import('../plan/direction.ts');
  const { world: _w } = { world };
  const { a, thread } = await _w();
  const jev = (choice: string, confidence = 0.9, threshold: number | null = 0.7) => ({ threshold, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice, confidence } } }; } } }) as never;
  expect(await directionNote(a, jev('change'), 'Let us sell to companies instead')).toBe(''); // a business that never chose: ordinary helpers
  await setStage(a, 'plan');
  expect(await directionNote(a, jev('change'), 'x')).toBe(''); // no plan written yet
  const c = await job(a, thread);
  await updateBusinessPlanTool.run({ section: 'offer', text: 'A weekend helper for small jobs.', quotes: ['too many small jobs and no time'] }, c);
  expect(await directionNote(a, jev('change'), 'Let us sell to companies instead')).toBe(DIRECTION_NOTE);
  expect(await directionNote(a, jev('detail'), 'What is a margin?')).toBe('');
  expect(await directionNote(a, jev('change', 0.4), 'Let us sell to companies instead')).toBe(''); // unsure: nothing is decided
  expect(await directionNote(a, jev('change', 0.9, null), 'Let us sell to companies instead')).toBe(''); // Jev not set up: nothing is guessed
  expect((await a.dal.find('audit_log', { action: 'plan.direction_flagged' })).length).toBe(1);
  await setStage(a, 'ideation');
  expect(await directionNote(a, jev('change'), 'Let us sell to companies instead')).toBe(''); // exploring: free
});
