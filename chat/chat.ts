import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { agentChat } from '../agents/chat.ts';
import { AGENTS, type Agent } from '../agents/core.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { chat as strategyChat } from '../strategy/strategy.ts';
import { buildWorkflow, type Drafter } from '../workflows/builder.ts';
import { viewVersion } from '../workflows/engine.ts';

// The Chat (spec 6.4, 7). Every agent can be reached here. A conversation is either pinned to one agent (the person
// chose it) or on Auto, where Jev picks the agent for each message (a typed routing decision, CLAUDE.md). When Jev is
// unsure or unavailable the person is asked once and their answer decides. A person can keep several conversations
// going at once; messages with no thread are the main conversation. Nothing here sends anything to a third party.

export type ChatAgent = Agent;
export interface ChatDeps { jev: Jev; drafter: Drafter; writer: Writer }
export type ChatResult = { status: 'handled'; agent: ChatAgent; routedBy: 'jev' | 'person' } | { status: 'choose'; reason: string };

export const ROUTE_QUESTION: JevQuestion = {
  type: 'choice',
  instructions: 'Which helper should take this request?',
  criteria: {
    builder: 'Create or change an automatic workflow: the steps, checks or approvals for how a piece of work is handled',
    strategy: 'Look at, plan or brainstorm the business, or ask about prices, margins, ideas or the business diagram',
    research: 'Look into a topic in the background and report back with sources',
    ops: 'Orders, order confirmations and order status',
    sales: 'Client enquiries and quotes',
    admin: 'Documents, deadlines, reminders and filing',
    customer_service: 'Messages from clients: sorting them and drafting replies',
    marketing: 'Marketing briefs and content drafts',
  },
};
export const CHOOSE_TEXT = 'I am not sure which helper should take this. Which one do you want?';

interface Msg { id: string; seq: number | string; role: 'user' | 'agent'; content: string; label: string | null; agent: ChatAgent | null; thread_id: string | null }
export interface Thread { id: string; title: string; agent: ChatAgent | null; created_by: string }
const fail = (m: string): never => { throw new AccountError(m); };
const isAgent = (x: string): x is ChatAgent => (AGENTS as readonly string[]).includes(x);

// threadId null is the main conversation.
export const messages = async (a: Actor, threadId: string | null = null) =>
  (await a.dal.find<Msg>('chat_messages')).filter((m) => (m.thread_id ?? null) === threadId).sort((x, y) => Number(x.seq) - Number(y.seq));
const say = (a: Actor, threadId: string | null, role: Msg['role'], content: string, agent: ChatAgent | null, label: 'question' | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label, agent, thread_id: threadId });

export const threads = async (a: Actor) => (await a.dal.find<Thread>('chat_threads')).sort((x, y) => x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
export async function thread(a: Actor, id: string): Promise<Thread> {
  return (await a.dal.find<Thread>('chat_threads', { id }))[0] ?? fail('That conversation does not exist.');
}
// agent null means Auto. A conversation pinned to a paused agent can still be created; the agent answers once it is turned back on.
export async function newThread(a: Actor, o: { title: string; agent: string | null }): Promise<string> {
  const title = o.title.trim().slice(0, 80);
  if (!title) fail('Give the conversation a name.');
  if (o.agent !== null && !isAgent(o.agent)) fail('Choose an agent from the list.');
  const id = randomUUID();
  await a.dal.insert('chat_threads', { id, title, agent: o.agent, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'chat.thread_created', entity: `chat_thread:${id}`, after: { agent: o.agent } });
  return id;
}

// What the page should offer next: the choice buttons, or nothing (an answer to the Builder's question is just a message).
export async function pending(a: Actor, threadId: string | null = null): Promise<'choose' | null> {
  const last = (await messages(a, threadId)).at(-1);
  return last?.role === 'agent' && last.label === 'question' && last.agent === null ? 'choose' : null;
}

async function dispatch(a: Actor, d: ChatDeps, agent: ChatAgent, text: string, recorded: boolean, threadId: string | null, answerTo?: string) {
  // Earlier turns of this conversation, without the message being answered. Every agent gets them.
  // Strategy saves the message itself; the others are saved just below.
  const turns = async (saved: boolean) => (await messages(a, threadId)).slice(0, saved ? (recorded ? -2 : -1) : undefined);
  if (agent === 'strategy') {
    const history = await turns(recorded);
    try { await strategyChat(a, text, d.writer, recorded, threadId, history); } catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Strategy agent could not be reached. Nothing was changed. Try again in a moment.'); }
    return;
  }
  if (!recorded) await say(a, threadId, 'user', text, agent);
  const history = await turns(true);
  if (agent !== 'builder') return void await say(a, threadId, 'agent', await agentChat(a, agent, text, d.writer, history), agent);
  let r;
  try { r = await buildWorkflow(a, d.drafter, { request: answerTo ?? text, answer: answerTo === undefined ? undefined : text, history }); }
  catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Builder could not be reached. Nothing was changed. Try again in a moment.'); }
  if (r.status === 'question') return void await say(a, threadId, 'agent', r.question, 'builder', 'question');
  if (r.status === 'unclear') return void await say(a, threadId, 'agent', r.message, 'builder');
  if (r.status === 'rejected') return void await say(a, threadId, 'agent', `I could not build that as asked. ${r.problems.join(' ')}`, 'builder');
  const v = await viewVersion(a.dal, r.versionId);
  await say(a, threadId, 'agent', `I drafted "${v.name}" (version ${v.version}). It ran once on made-up data and nothing was changed. Open Business to read the plan and the steps, and to ask for it to be turned on.`, 'builder');
}

const audit = (a: Actor, agent: ChatAgent, by: 'jev' | 'person', threadId: string | null, jevReason?: string) =>
  appendAudit(a.dal, { actor: by === 'person' ? a.profileId : 'system', action: 'chat.routed', entity: `profile:${a.profileId}`, after: { agent, by, ...(threadId ? { thread: threadId } : {}), ...(jevReason ? { jev: jevReason } : {}) } });

export async function send(a: Actor, d: ChatDeps, text: string, threadId: string | null = null): Promise<ChatResult> {
  text = text.trim();
  if (!text) fail('Write a message first.');
  if (text.length > 4000) fail('That message is too long. Please shorten it.');
  const pinned = threadId ? (await thread(a, threadId)).agent : null;
  const all = await messages(a, threadId);
  const last = all.at(-1);
  // The Builder asked its one question: this message is the answer, so it stays with the Builder.
  if (last?.role === 'agent' && last.label === 'question' && last.agent === 'builder') {
    const request = all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content ?? fail('I lost the request this answers. Please ask again.');
    await say(a, threadId, 'user', text, 'builder');
    await dispatch(a, d, 'builder', text, true, threadId, request);
    return { status: 'handled', agent: 'builder', routedBy: 'person' };
  }
  if (last?.role === 'agent' && last.label === 'question' && last.agent === null) fail('Choose an agent for your last message first.');
  // A conversation pinned to an agent skips routing: the person already chose.
  if (pinned) {
    await audit(a, pinned, 'person', threadId);
    await dispatch(a, d, pinned, text, false, threadId);
    return { status: 'handled', agent: pinned, routedBy: 'person' };
  }
  const r = await decide(a, d.jev, 'routing', ROUTE_QUESTION, { request: text });
  if (!r.ok) {
    await say(a, threadId, 'user', text, null);
    await say(a, threadId, 'agent', CHOOSE_TEXT, null, 'question');
    return { status: 'choose', reason: r.reason };
  }
  const agent = r.label as ChatAgent;
  await audit(a, agent, 'jev', threadId);
  await dispatch(a, d, agent, text, false, threadId);
  return { status: 'handled', agent, routedBy: 'jev' };
}

// The person's answer to "which one?". The saved request goes to that agent; the question is not asked again.
export async function choose(a: Actor, d: ChatDeps, agent: string, threadId: string | null = null): Promise<ChatResult> {
  if (!isAgent(agent)) fail('Choose an agent from the list.');
  if ((await pending(a, threadId)) !== 'choose') fail('There is nothing waiting for you to choose.');
  const all = await messages(a, threadId);
  const request = all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content ?? fail('I lost the request. Please ask again.');
  await audit(a, agent as ChatAgent, 'person', threadId);
  await dispatch(a, d, agent as ChatAgent, request, true, threadId);
  return { status: 'handled', agent: agent as ChatAgent, routedBy: 'person' };
}
