import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { agentChat } from '../agents/chat.ts';
import { startFromChat, type TeamDeps } from '../agents/team.ts';
import { AGENTS, type Agent } from '../agents/core.ts';
import { canonicalAgent } from '../agents/capabilities.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { Assist } from '../extraction/extract.ts';
import { chat as strategyChat } from '../strategy/strategy.ts';
import { buildWorkflow, reviseWorkflow, type Drafter } from '../workflows/builder.ts';
import { CutOffError } from '../agents/llm.ts';
import { MAX_PARTS, MAX_PART_CHARS } from '../config/asks.ts';
import { compactThread, contextFor } from '../agents/context.ts';
import { createClient, stageList, visibleClientIds } from './clients.ts';
import { decideFromChat } from './approve.ts';
import { compareSuppliers, jobFromChat, listNotes, prepareBulkQuote, prepareMessage, prepareQuote, prepareRepeat, prepareRfq, proposeSupplierOrders, type QuoteParser, type RfqReader } from './session.ts';
import { changeSummary, type Definition } from '../workflows/definition.ts';

// The Chat (spec 6.4, 7). Every agent can be reached here, but nobody picks one: Jev routes each message (a typed
// routing decision, CLAUDE.md), so one session can involve several agents. When Jev is unsure or unavailable nothing is
// guessed: the person is asked to say a little more and their next message is routed again. A person can keep several
// sessions going; every message belongs to a session (the old no-thread conversation was reset, 5 Nov 2026). Nothing here
// sends anything to a third party.

export type ChatAgent = Agent;
// assist: reads uploaded documents in the background. Left out, uploads are only stored (until processPending runs).
// sender: sends an email when a mail server is set (the invitation link; the daily digest has its own). Left out, nothing is emailed.
export type ClientReader = (text: string) => Promise<{ name?: string } | null>;
export interface ChatDeps { rfqReader?: RfqReader; ask?: (prompt: string) => Promise<string>; contextWindow?: number; jev: Jev; drafter: Drafter; writer: Writer; quoter?: QuoteParser; clientReader?: ClientReader; team?: TeamDeps; assist?: Assist; sender?: { send(m: { to: string; subject: string; text: string }): Promise<void> } }
export type ChatResult = { status: 'handled'; agent: ChatAgent; routedBy: 'jev' | 'person' } | { status: 'unsure'; reason: string };

export const ROUTE_QUESTION: JevQuestion = {
  type: 'choice',
  instructions: 'Which helper should take this request?',
  criteria: {
    builder: 'Create or change an automatic workflow, check or run one, or the day-to-day work of orders, order confirmations and order status',
    plan: 'Look at, plan or brainstorm the business, or ask about prices, margins, ideas or the business diagram (the Admin helper plans)',
    research: 'Look into a topic on the internet or in other data and report back with sources',
    sales: 'Client enquiries, quotes, messages from clients and replies to them, and deliveries',
    admin: 'Day-to-day back office: documents and filing, keeping track of what expires (a licence, a contract or an insurance renewal, and its reminder), expenses, or a question from the team about how things work here',
    secretary: 'Meetings and time with people: minutes, action items or a follow-up email after a meeting or call, who is free when and finding a time, a reminder about a person or a meeting, or what is on today',
    marketing: 'Marketing briefs and content drafts',
  },
};
// The Builder both builds workflows and does the day-to-day work (the old Ops agent). Which one a message is, is a typed decision, so Jev makes it.
export const BUILDER_KIND: JevQuestion = {
  type: 'choice', instructions: 'Is this a request about building a workflow, or about the day-to-day work?',
  criteria: { build: 'Create, change, check or run an automatic workflow', work: 'Day-to-day work: orders, order confirmations, order status, or a question about what the business has on record' },
};
// In a client's chat: what is the person asking for? A typed decision, so Jev makes it. Unsure means the message is routed as usual.
export const ACTION_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'What is the person asking to be done for this client?',
  criteria: {
    quote: 'Prepare a quote for this client: what to quote, how many, at what price or markup',
    repeat: 'Quote this client the same as their last quote again: the same items, quantities and prices, with nothing new said',
    rfq: 'Ask the suppliers for a price on something this client wants: what it is and, if said, how many',
    compare: 'Compare what the suppliers charge for an item, or say which supplier is cheapest',
    supplier_order: 'Place the order for this client with the suppliers: buy what the approved quote needs',
    confirm: 'Write the order confirmation for this client',
    remind: 'Write a payment reminder for this client',
    job: 'Add a small job or to-do to this client\'s list',
    other: 'Anything else: a question, a note, a workflow, a message from the client',
  },
};
// Sales, Marketing and Admin can be told to go and do a piece of work on their own (founder, 8 Nov 2026), in a client's chat or any other. A typed
// decision, so Jev makes it: unsure means it is answered in the chat as before and nothing is started.
export const JOB_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'Is the person asking the helper to go and do a piece of work on its own and come back with a result?',
  criteria: {
    job: 'They ask the helper to go and do something and report back: find, gather, prepare, draft, check, compare, work out',
    chat: 'A question, a short request for an answer now, or conversation',
  },
};
// In a chat that is not about one client: is the person asking for quotes for several clients at once? Jev decides; unsure means the message is routed as usual.
export const BULK_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'Is the person asking to prepare quotes for several clients at once?',
  criteria: {
    quote_many: 'Prepare quotes for several clients at once, for example everyone who has not been quoted yet',
    other: 'Anything else: a question, one client, a workflow, a job, conversation',
  },
};
// In a chat that has no client yet: is it about one particular client? Jev decides (unsure means it is routed as usual). If it is, the helper finds
// out what it needs to open the client's session: a name and an email address (founder, 10 Nov 2026: no form, it all happens in the chat).
export const NEW_CLIENT_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'Is this message about one particular client or customer of the business?',
  criteria: {
    client: 'It is about one particular client or customer: introducing a new one, an enquiry from or for them, what they want, or work for them',
    other: 'Anything else: a general question, the business as a whole, a workflow, research, marketing, documents, or several clients at once',
  },
};
const EMAIL = /[^\s@<>,;()"']+@[^\s@<>,;()"']+\.[^\s@<>,;()"'.]+/;
const JOBBERS: ChatAgent[] = ['sales', 'marketing', 'admin', 'secretary'];
export const UNSURE_TEXT = 'I am not sure who should take this yet. Could you tell me a little more about what you need?';

interface Msg { id: string; seq: number | string; created_at: Date | string; role: 'user' | 'agent'; content: string; label: string | null; agent: ChatAgent | null; thread_id: string | null; approval_id: string | null; author: string | null }
export interface Thread { id: string; title: string; agent: ChatAgent | null; client_id: string | null; workflow_id: string | null; created_by: string; created_at: Date | string }
const fail = (m: string): never => { throw new AccountError(m); };
const isAgent = (x: string): x is ChatAgent => (AGENTS as readonly string[]).includes(x);

// threadId null is the main conversation.
// A chat's own messages are asked for by chat (indexed), not by loading every message of every chat.
export const messages = async (a: Actor, threadId: string | null = null) =>
  (threadId ? await a.dal.find<Msg>('chat_messages', { thread_id: threadId }) : (await a.dal.find<Msg>('chat_messages')).filter((m) => !m.thread_id)).sort((x, y) => Number(x.seq) - Number(y.seq)).map((m) => (m.agent ? { ...m, agent: canonicalAgent(m.agent) as ChatAgent } : m)); // earlier Strategy rows read as Admin
const say = (a: Actor, threadId: string | null, role: Msg['role'], content: string, agent: ChatAgent | null, label: 'question' | 'complete' | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label, agent, thread_id: threadId });

// A client's chat is seen only by those who may see that client (admins see all; see clients.ts).
export const threads = async (a: Actor) => {
  const seen = await visibleClientIds(a);
  return (await a.dal.find<Thread>('chat_threads')).filter((x) => (!x.client_id || seen.has(x.client_id))).sort((x, y) => x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
};
export async function thread(a: Actor, id: string): Promise<Thread> {
  const t = (await a.dal.find<Thread>('chat_threads', { id }))[0];
  if (!t || (t.client_id && !(await visibleClientIds(a)).has(t.client_id))) fail('That conversation does not exist.');
  return t;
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

async function dispatch(a: Actor, d: ChatDeps, agent: ChatAgent, text: string, recorded: boolean, threadId: string | null, work = false, plan = false) {
  // Earlier turns of this conversation, without the message being answered. Every agent gets them.
  // Strategy saves the message itself; the others are saved just below.
  // What the helper reads of this chat is managed like a context window: everything so far, or the latest summary plus what came after (agents/context.ts).
  const turns = async (saved: boolean) => { const all = threadId ? await contextFor(a, threadId, d.writer, d.contextWindow) : []; return all.slice(0, saved ? (recorded ? -2 : -1) : undefined); };
  if (agent === 'admin' && plan) {
    const history = await turns(recorded);
    try { await strategyChat(a, text, d.writer, recorded, threadId, history); } catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Admin agent could not be reached. Nothing was changed. Try again in a moment.'); }
    return;
  }
  if (!recorded) await say(a, threadId, 'user', text, agent);
  const history = await turns(true);
  if (d.team && threadId && JOBBERS.includes(agent)) {
    const k = await decide(a, d.jev, 'routing', JOB_QUESTION, { request: text });
    if (k.ok && k.label === 'job') {
      const th = await thread(a, threadId);
      const notes = th.client_id ? (await listNotes(a, threadId)).map((n) => `- ${String(n.value)}`).join('\n') : '';
      const context = th.client_id ? `This is for the client "${th.title}".${notes ? `\nNotes in this client session:\n${notes}` : ''}` : undefined;
      await startFromChat(a, d.team, agent, text, threadId, context);
      return void await say(a, threadId, 'agent', `I have started on it. I will post what I find here when I am done, with the sources I really read.`, agent);
    }
  }
  if (agent !== 'builder' || work || !threadId) return void await say(a, threadId, 'agent', await agentChat(a, agent, text, d.writer, history, d.team, threadId ?? undefined), agent);
  await buildInThread(a, d, threadId, text);
}

export const CUT_OFF = 'That was too much for the Builder to read in one go, and it came back with nothing. Nothing was changed. Send it in smaller parts, one topic at a time.';

const audit = (a: Actor, agent: ChatAgent, by: 'jev' | 'person', threadId: string | null, jevReason?: string) =>
  appendAudit(a.dal, { actor: by === 'person' ? a.profileId : 'system', action: 'chat.routed', entity: `profile:${a.profileId}`, after: { agent, by, ...(threadId ? { thread: threadId } : {}), ...(jevReason ? { jev: jevReason } : {}) } });

export async function send(a: Actor, d: ChatDeps, text: string, threadId: string): Promise<ChatResult> {
  text = text.trim();
  if (!text) fail('Write a message first.');
  if (text.length > 4000) fail('That message is too long. Please shorten it.');
  const cm = text.match(/^\/compact(?:\s+([\s\S]*))?$/i); // a person asks for the older part of the chat to be compacted (not routed, not a message to a helper)
  if (cm) {
    await thread(a, threadId);
    const r = await compactThread(a, threadId, d.writer, { focus: cm[1]?.trim() || undefined });
    if (!r) await say(a, threadId, 'agent', 'Nothing to compact yet: this chat is still short.', null);
    return { status: 'handled', agent: 'admin', routedBy: 'person' };
  }
  const open = await thread(a, threadId);
  const all = await messages(a, threadId);
  const last = all.at(-1);
  // In a client's chat, "quote him ..." or "write the confirmation" makes a preview with one button, not a reply (founder, 8 Nov 2026).
  // A card waiting in this chat can be answered by saying so (chat/approve.ts); Jev decides whether the message is a yes, a no or a change.
  if ((open.client_id || !open.workflow_id) && await decideFromChat(a, d, { threadId, text, client: !!open.client_id, all, saveUser: () => say(a, threadId, 'user', text, 'sales'), audit: () => audit(a, 'sales', 'jev', threadId) })) return { status: 'handled', agent: 'sales', routedBy: 'jev' };
  // Speed (founder, 13 Nov 2026: as close to instant as possible): the questions below do not depend on each other, so they are asked side by side. Routing is the one almost every
  // message needs, so it starts now; if another question turns out to act on the message, the routing answer is simply not used.
  const earlier = last?.role === 'agent' && last.label === 'question' && last.agent === null ? all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content : undefined; // after "tell me more", Jev sees the earlier message too, so a short answer can still be routed
  // A short message ("send it again", "same but 15%") means little alone: Jev also sees what the person said just before it, always, not only after a question.
  const before = earlier ?? (text.length < 60 ? all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content.slice(0, 500) : undefined);
  const routed = decide(a, d.jev, 'routing', ROUTE_QUESTION, before ? { request: text, earlier: before } : { request: text });
  void routed.catch(() => undefined);
  const generic = !open.client_id && !open.workflow_id && open.agent === null;
  const asking = last?.role === 'agent' && last.label === 'question' && last.agent === 'sales';
  const bulkAsked = generic && d.quoter ? decide(a, d.jev, 'routing', BULK_QUESTION, { request: text }) : undefined;
  const newAsked = generic && d.clientReader && !asking ? decide(a, d.jev, 'routing', NEW_CLIENT_QUESTION, { request: text }) : undefined;
  void bulkAsked?.catch(() => undefined); void newAsked?.catch(() => undefined);
  if (open.client_id) {
    const q = await decide(a, d.jev, 'routing', ACTION_QUESTION, before ? { request: text, earlier: before } : { request: text });
    // The helper just asked what it needs to make a quote ("which supplier?"). A reply that is not a new request of its own is the answer:
    // it is read together with what was asked before, so "alpha" is not lost. Jev unsure or down: nothing is assumed.
    if (d.quoter && q.ok && q.label === 'other' && last?.role === 'agent' && last.label === 'question' && last.agent === 'sales' && !last.approval_id) {
      const mine: string[] = [];
      for (const m of [...all].reverse()) { if (m.role === 'user') mine.unshift(m.content); else if (m.label !== 'question') break; }
      await say(a, threadId, 'user', text, 'sales');
      await audit(a, 'sales', 'jev', threadId);
      await prepareQuote(a, d.quoter, threadId, [...mine.slice(-4), text].join('\n').slice(-4000));
      return { status: 'handled', agent: 'sales', routedBy: 'jev' };
    }
    if (q.ok && q.label !== 'other') {
      await say(a, threadId, 'user', text, 'sales');
      await audit(a, 'sales', 'jev', threadId);
      if (q.label === 'repeat') await prepareRepeat(a, threadId, new Date(), d.quoter);
      else if (q.label === 'rfq') { if (d.rfqReader) await prepareRfq(a, d.rfqReader, threadId, text); else await say(a, threadId, 'agent', 'Asking suppliers is not connected here, so nothing was prepared.', 'sales'); }
      else if (q.label === 'compare') { if (d.rfqReader) await compareSuppliers(a, d.rfqReader, threadId, text); else await say(a, threadId, 'agent', 'Comparing suppliers is not connected here.', 'sales'); }
      else if (q.label === 'supplier_order') { if (!(await proposeSupplierOrders(a, threadId))) await say(a, threadId, 'agent', 'Nothing new to order: each supplier already has an order for this quote, or no line of the quote has a supplier.', 'sales'); }
      else if (q.label === 'quote') { if (d.quoter) await prepareQuote(a, d.quoter, threadId, text); else await say(a, threadId, 'agent', 'Quotes are not connected here, so nothing was prepared.', 'sales'); }
      else if (q.label === 'job') await jobFromChat(a, threadId, text);
      else await prepareMessage(a, threadId, q.label === 'confirm' ? 'confirmation' : 'reminder');
      return { status: 'handled', agent: 'sales', routedBy: 'jev' };
    }
  }
  if (bulkAsked) {
    const b = await bulkAsked;
    if (b.ok && b.label === 'quote_many') {
      await say(a, threadId, 'user', text, 'sales');
      await audit(a, 'sales', 'jev', threadId);
      await prepareBulkQuote(a, d.quoter!, threadId, text);
      return { status: 'handled', agent: 'sales', routedBy: 'jev' };
    }
  }
  // A chat with no client yet that is about one: find out who they are and how to reach them, then it becomes their session.
  if (generic && d.clientReader) {
    const c = newAsked ? await newAsked : null;
    if (asking || (c?.ok && c.label === 'client')) {
      await say(a, threadId, 'user', text, 'sales');
      await audit(a, 'sales', 'jev', threadId);
      await openClientFromChat(a, d.clientReader, threadId);
      return { status: 'handled', agent: 'sales', routedBy: 'jev' };
    }
  }
  const r = await routed; // already asked, above
  // Jev was not sure which helper (founder, 11 Nov 2026): the Admin helper takes it, and the audit says why. If Jev is unavailable or not set up
  // it is still not asked of anyone else: a person is asked to say more.
  const unsure = !r.ok && !r.unavailable && r.confidence !== undefined;
  if (!r.ok && !unsure) {
    await say(a, threadId, 'user', text, null);
    await say(a, threadId, 'agent', UNSURE_TEXT, null, 'question');
    return { status: 'unsure', reason: r.reason };
  }
  const plan = r.ok && r.label === 'plan'; // planning is the Admin helper's work in its workspace
  const agent: ChatAgent = r.ok ? (plan ? 'admin' : r.label as ChatAgent) : 'admin';
  if (!r.ok) { await audit(a, 'admin', 'jev', threadId, `unsure, so the Admin helper took it: ${r.reason}`); await dispatch(a, d, 'admin', text, false, threadId); return { status: 'handled', agent: 'admin', routedBy: 'jev' }; }
  let work = false;
  if (agent === 'builder') {
    const k = await decide(a, d.jev, 'routing', BUILDER_KIND, { request: text });
    if (!k.ok) { await say(a, threadId, 'user', text, null); await say(a, threadId, 'agent', UNSURE_TEXT, null, 'question'); return { status: 'unsure', reason: k.reason }; }
    work = k.label === 'work';
  }
  await audit(a, agent, 'jev', threadId);
  await dispatch(a, d, agent, text, false, threadId, work, plan);
  return { status: 'handled', agent, routedBy: 'jev' };
}

// Reads the whole chat so far for a name and an address. Missing either: ask for just that. Both: the chat becomes the client's session.
async function openClientFromChat(a: Actor, read: ClientReader, threadId: string): Promise<void> {
  const mine = (await messages(a, threadId)).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const email = mine.match(EMAIL)?.[0].toLowerCase();
  let name: string | undefined;
  try { name = (await read(mine))?.name?.trim() || undefined; } catch { name = undefined; }
  const ask = (m: string) => say(a, threadId, 'agent', m, 'sales', 'question');
  if (!name || !email) return void await ask(`This looks like a chat about a client. To open their session I need ${!name && !email ? 'their name and an email address' : !name ? 'their name' : 'an email address for them'}${name ? ` (I have the name ${name})` : email ? ` (I have the address ${email})` : ''}. ${!name && !email ? 'What are they?' : 'What is it?'}`);
  const same = (await a.dal.find<{ name: string; email: string | null }>('counterparties', { type: 'client' })).find((c) => c.name.toLowerCase() === name.toLowerCase() || c.email?.toLowerCase() === email);
  if (same) return void await say(a, threadId, 'agent', `${same.name} is already a client, so I have not made a second one. Open their session from the client list.`, 'sales');
  try {
    await createClient(a, name, { email, threadId });
    await say(a, threadId, 'agent', `Done: this is now ${name}'s session, and I have ${email} as the way to reach them. Tell me what you need for them, for example a quote.`, 'sales');
  } catch (e) {
    if (!(e instanceof AccountError)) throw e;
    await ask(`${e.message} Tell me another ${/address/.test(e.message) ? 'email address' : 'name'}.`);
  }
}

// --- Sessions -------------------------------------------------------------------------------
// What the Chat tab lists: every session with something in it, newest activity first, and the agents that took part.
// client is set for a client's chat: the stage the client is at. A client's chat is listed even before anything is said in it.
// by: who brought the client in (null: an email from the client opened it). mine: this person handles it already; if not, working on it makes it theirs.
export interface Session { id: string; title: string; last: Date | string; agents: ChatAgent[]; client?: { id: string; stage: string; by: string | null; mine: boolean } }
export async function sessions(a: Actor): Promise<Session[]> {
  const activity = new Map((await a.dal.threadActivity()).map((x) => [x.thread_id, x]));
  const stages = new Map((await a.dal.find<{ id: string; stage: string | null }>('counterparties')).map((c) => [c.id, c.stage]));
  const first = (await stageList(a))[0];
  const mineSet = new Set((await a.dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).filter((x) => x.profile_id === a.profileId && !x.revoked_at).map((x) => x.counterparty_id));
  const byMail = new Set((await a.dal.find<{ entity: string }>('audit_log', { action: 'client.opened_from_email' })).map((e) => e.entity.slice(e.entity.indexOf(':') + 1)));
  const who = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
  const out: Session[] = [];
  for (const th of await threads(a)) {
    const act = activity.get(th.id);
    if (!act && !th.client_id) continue;
    const seen = new Set(act?.agents ?? []);
    const client = th.client_id ? { id: th.client_id, stage: stages.get(th.client_id) ?? first, by: byMail.has(th.client_id) ? null : who.get(th.created_by) ?? null, mine: mineSet.has(th.client_id) } : undefined;
    out.push({ id: th.id, title: th.title, last: act?.last ?? th.created_at, agents: AGENTS.filter((g) => seen.has(g) || (g === 'admin' && seen.has('strategy' as ChatAgent))), ...(client && { client }) });
  }
  return out.sort((x, y) => +new Date(y.last) - +new Date(x.last));
}

// The box on the Chat landing page: the first message opens a new session, named after it, and is routed like any other.
export async function startSession(a: Actor, d: ChatDeps, text: string): Promise<string> {
  const t = text.trim();
  if (!t) fail('Write a message first.');
  if (t.length > 4000) fail('That message is too long. Please shorten it.');
  const id = await newThread(a, { title: t.replace(/\s+/g, ' ').slice(0, 60), agent: null });
  await send(a, d, t, id);
  return id;
}

// Splits at blank lines, packing paragraphs into parts of about MAX_PART_CHARS (a single huge paragraph is cut at a sentence). At most MAX_PARTS.
export function splitParts(text: string): string[] {
  if (text.length <= MAX_PART_CHARS) return [text];
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/).flatMap((p) => p.length <= MAX_PART_CHARS ? [p] : p.match(/[^.!?]+[.!?]*\s*/g) ?? [p])) {
    if (out.length && (out.at(-1)! + '\n\n' + para).length <= MAX_PART_CHARS) out[out.length - 1] += '\n\n' + para.trim();
    else out.push(para.trim());
  }
  if (out.length > MAX_PARTS) fail(`That message is too long to read in one go (it would need ${out.length} parts; the most is ${MAX_PARTS}). Please send it in two or three messages.`);
  return out.filter(Boolean);
}

// A Builder chat builds a workflow one message at a time (founder, 4 Nov 2026, now per chat, 8 Nov 2026): the first message starts a
// workflow, each later one in the same chat adds to it. Nothing ends it: it is a draft until someone asks for it to be turned on in
// Business, and then the normal approval applies. A long message (a pasted procedure) is read in parts, each built on what the earlier
// parts added. A part that fails stops the rest, and the reply says which parts are in and which are not: nothing is reported as built
// that was not.
export async function buildInThread(a: Actor, d: Pick<ChatDeps, 'drafter' | 'jev'>, threadId: string, text: string): Promise<void> {
  const history = (await messages(a, threadId)).slice(0, -1);
  let parts: string[];
  try { parts = splitParts(text); } catch (e) { if (e instanceof AccountError) return void await say(a, threadId, 'agent', e.message, 'builder'); throw e; }
  const added: string[] = []; let started = false, stop = '', stoppedAt = 0;
  for (const [i, part] of parts.entries()) {
    const wf = (await thread(a, threadId)).workflow_id;
    const prior = wf ? (await a.dal.find<{ version: number; definition: Definition }>('workflow_versions', { workflow_id: wf })).sort((x, y) => y.version - x.version)[0]?.definition : undefined;
    let r;
    try {
      const req = { request: part, history, jev: d.jev };
      r = wf ? await reviseWorkflow(a, d.drafter, wf, req, true) : await buildWorkflow(a, d.drafter, req, true);
    } catch (e) {
      if (e instanceof AccountError) throw e;
      stop = e instanceof CutOffError ? CUT_OFF : 'The Builder could not be reached. Nothing was changed. Try again in a moment.'; stoppedAt = i + 1; break;
    }
    if (r.status === 'unclear') stop = r.message;
    else if (r.status === 'rejected') stop = `I could not add that as asked. ${r.problems.join(' ')}`;
    else if (r.status !== 'drafted') stop = 'I could not add that. Please say it again in a little more detail.';
    if (stop) { stoppedAt = i + 1; break; }
    if (r.status === 'drafted' && !wf) await a.dal.update('chat_threads', { workflow_id: r.workflowId }, { id: threadId });
    const [now] = await a.dal.find<{ definition: Definition }>('workflow_versions', { id: (r as { versionId: string }).versionId });
    const known = new Set(prior?.steps.map((s) => s.id));
    const fresh = now.definition.steps.filter((s) => !known.has(s.id)).map((s) => s.label);
    if (!prior) started = true;
    if (fresh.length) added.push(...fresh);
    else if (prior) { const ch = changeSummary(prior, now.definition).slice(0, 3).join('; '); if (ch) added.push(ch); }
  }
  const said = (!added.length && !started ? '' : `${started ? 'Started the workflow. ' : ''}${added.length ? `Added: ${added.join('; ')}.` : ''}`.trim());
  const next = 'Keep going in this chat, or open Business to read the plan and ask for it to be turned on. It runs once on made-up data first, which does not show it is right for your real work, and nothing is live until it is approved.';
  if (parts.length === 1) return void await say(a, threadId, 'agent', stop ? stop : `${said || 'Changed: nothing new.'} ${next}`, 'builder');
  const outcome = stop
    ? `Your message was long, so I read it in ${parts.length} parts. ${stoppedAt === 1 ? 'Nothing from it is in yet' : stoppedAt === 2 ? 'Part 1 is in' : `Parts 1 to ${stoppedAt - 1} are in`}${said ? `. ${said}` : ''}. Part ${stoppedAt} was not added, and neither were the parts after it. ${stop} Send the rest again, in smaller pieces.`
    : `Your message was long, so I read it in ${parts.length} parts. ${said || 'Nothing new was added.'} Check the plan in Business: anything in your message that is not there was not added. ${next}`;
  await say(a, threadId, 'agent', outcome, 'builder');
}
