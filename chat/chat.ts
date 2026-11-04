import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { chat as strategyChat } from '../strategy/strategy.ts';
import { buildWorkflow, type Drafter } from '../workflows/builder.ts';
import { viewVersion } from '../workflows/engine.ts';

// The Chat (spec 6.4, 7). One conversation, handled by the builder or the strategy agent. Which one is a typed
// routing decision, so Jev makes it (CLAUDE.md). When Jev is unsure or unavailable the person is asked once, in
// fixed words, and their answer decides. Nothing here sends anything to a third party.

export type ChatAgent = 'builder' | 'strategy';
export interface ChatDeps { jev: Jev; drafter: Drafter; writer: Writer }
export type ChatResult = { status: 'handled'; agent: ChatAgent; routedBy: 'jev' | 'person' } | { status: 'choose'; reason: string };

export const ROUTE_QUESTION: JevQuestion = {
  type: 'choice',
  instructions: 'Which helper should take this request?',
  criteria: {
    builder: 'Create or change an automatic workflow: the steps, checks or approvals for how a piece of work is handled',
    strategy: 'Look at, research, brainstorm or plan the business, or ask about prices, margins, ideas or the business diagram',
  },
};
export const CHOOSE_TEXT = 'I am not sure which helper should take this. The Builder creates or changes workflows. The Strategy agent looks at and plans the business. Which one do you want?';

interface Msg { id: string; seq: number | string; role: 'user' | 'agent'; content: string; label: string | null; agent: ChatAgent | null }
const fail = (m: string): never => { throw new AccountError(m); };

export const messages = async (a: Actor) => (await a.dal.find<Msg>('chat_messages')).sort((x, y) => Number(x.seq) - Number(y.seq));
const say = (a: Actor, role: Msg['role'], content: string, agent: ChatAgent | null, label: 'question' | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label, agent });

// What the page should offer next: the choice buttons, or nothing (an answer to the Builder's question is just a message).
export async function pending(a: Actor): Promise<'choose' | null> {
  const last = (await messages(a)).at(-1);
  return last?.role === 'agent' && last.label === 'question' && last.agent === null ? 'choose' : null;
}

async function dispatch(a: Actor, d: ChatDeps, agent: ChatAgent, text: string, recorded: boolean, answerTo?: string) {
  if (agent === 'strategy') {
    try { await strategyChat(a, text, d.writer, recorded); } catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Strategy agent could not be reached. Nothing was changed. Try again in a moment.'); }
    return;
  }
  if (!recorded) await say(a, 'user', text, 'builder');
  let r;
  try { r = await buildWorkflow(a, d.drafter, { request: answerTo ?? text, answer: answerTo === undefined ? undefined : text }); }
  catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Builder could not be reached. Nothing was changed. Try again in a moment.'); }
  if (r.status === 'question') return void await say(a, 'agent', r.question, 'builder', 'question');
  if (r.status === 'unclear') return void await say(a, 'agent', r.message, 'builder');
  if (r.status === 'rejected') return void await say(a, 'agent', `I could not build that as asked. ${r.problems.join(' ')}`, 'builder');
  const v = await viewVersion(a.dal, r.versionId);
  await say(a, 'agent', `I drafted "${v.name}" (version ${v.version}). It ran once on made-up data and nothing was changed. Open Business to read the plan and the steps, and to ask for it to be turned on.`, 'builder');
}

const audit = (a: Actor, agent: ChatAgent, by: 'jev' | 'person', jevReason?: string) =>
  appendAudit(a.dal, { actor: by === 'person' ? a.profileId : 'system', action: 'chat.routed', entity: `profile:${a.profileId}`, after: { agent, by, ...(jevReason ? { jev: jevReason } : {}) } });

export async function send(a: Actor, d: ChatDeps, text: string): Promise<ChatResult> {
  text = text.trim();
  if (!text) fail('Write a message first.');
  if (text.length > 4000) fail('That message is too long. Please shorten it.');
  const last = (await messages(a)).at(-1);
  // The Builder asked its one question: this message is the answer, so it stays with the Builder.
  if (last?.role === 'agent' && last.label === 'question' && last.agent === 'builder') {
    const all = await messages(a);
    const request = all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content ?? fail('I lost the request this answers. Please ask again.');
    await say(a, 'user', text, 'builder');
    await dispatch(a, d, 'builder', text, true, request);
    return { status: 'handled', agent: 'builder', routedBy: 'person' };
  }
  if (last?.role === 'agent' && last.label === 'question' && last.agent === null) fail('Choose the Builder or the Strategy agent for your last message first.');
  const r = await decide(a, d.jev, 'routing', ROUTE_QUESTION, { request: text });
  if (!r.ok) {
    await say(a, 'user', text, null);
    await say(a, 'agent', CHOOSE_TEXT, null, 'question');
    return { status: 'choose', reason: r.reason };
  }
  const agent = r.label as ChatAgent;
  await audit(a, agent, 'jev');
  await dispatch(a, d, agent, text, false);
  return { status: 'handled', agent, routedBy: 'jev' };
}

// The person's answer to "which one?". The saved request goes to that agent; the question is not asked again.
export async function choose(a: Actor, d: ChatDeps, agent: string): Promise<ChatResult> {
  if (agent !== 'builder' && agent !== 'strategy') fail('Choose the Builder or the Strategy agent.');
  if ((await pending(a)) !== 'choose') fail('There is nothing waiting for you to choose.');
  const all = await messages(a);
  const request = all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content ?? fail('I lost the request. Please ask again.');
  await audit(a, agent as ChatAgent, 'person');
  await dispatch(a, d, agent as ChatAgent, request, true);
  return { status: 'handled', agent: agent as ChatAgent, routedBy: 'person' };
}
