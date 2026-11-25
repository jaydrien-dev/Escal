import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { agentChat, talk } from '../agents/chat.ts';
import type { TeamDeps } from '../agents/team.ts';
import { coordinate } from './case.ts';
import { AGENTS, type Agent } from '../agents/core.ts';
import { canonicalAgent } from '../agents/capabilities.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { Assist } from '../extraction/extract.ts';
import { chat as strategyChat } from '../strategy/strategy.ts';
import { compactThread, contextFor } from '../agents/context.ts';
import { createClient, stageList, visibleClientIds } from './clients.ts';
import { decideFromChat } from './approve.ts';
import { directionNote } from '../plan/direction.ts';
import { compareSuppliers, jobFromChat, listNotes, prepareBulkQuote, prepareMessage, prepareQuote, prepareRepeat, prepareRfq, proposeSupplierOrders, type QuoteParser, type RfqReader } from './session.ts';

// The Chat (spec 6.4, 7). Every agent can be reached here, but nobody picks one: Jev routes each message (a typed
// routing decision, CLAUDE.md), so one session can involve several agents. When Jev is unsure or unavailable nothing is
// guessed: the person is asked to say a little more and their next message is routed again. A person can keep several
// sessions going; every message belongs to a session (the old no-thread conversation was reset, 5 Nov 2026). Nothing here
// sends anything to a third party.

export type ChatAgent = Agent;
// assist: reads uploaded documents in the background. Left out, uploads are only stored (until processPending runs).
// sender: sends an email when a mail server is set (the invitation link; the daily digest has its own). Left out, nothing is emailed.
export type ClientReader = (text: string) => Promise<{ name?: string } | null>;
export interface ChatDeps { noWork?: boolean; rfqReader?: RfqReader; ask?: (prompt: string) => Promise<string>; contextWindow?: number; jev: Jev; writer: Writer; quoter?: QuoteParser; clientReader?: ClientReader; team?: TeamDeps; assist?: Assist; sender?: { send(m: { to: string; subject: string; text: string }): Promise<void> } }
export type ChatResult = { status: 'handled'; agent: ChatAgent; routedBy: 'jev' | 'person' } | { status: 'unsure'; reason: string };

export const ROUTE_QUESTION: JevQuestion = {
  type: 'choice',
  instructions: 'Which helper should take this request? Choose a helper other than admin ONLY when the person names that helper in the message (for example "research agent, find ..." or "ask sales to ..."). Every other request goes to admin, who brings in the others and lets the team discuss it.',
  criteria: {
    admin: 'The default for everything: any request, question, job, quote, message, document, meeting, plan or idea where the person does not name another helper',
    plan: 'The person asks to look at, plan or brainstorm the business, prices, margins, ideas or the business diagram (the Admin helper plans), but NOT when they ask the team, the helpers or everyone to plan, discuss or figure something out together (that is admin)',
    research: 'The person names the research helper or research agent ("research agent, ...")',
    sales: 'The person names the sales helper or sales agent ("sales agent, ...")',
    secretary: 'The person names the secretary ("secretary, ...")',
    marketing: 'The person names the marketing helper or marketing agent ("marketing agent, ...")',
    accounting: 'The person names the accounting helper or accounting agent ("accounting agent, ...")',
  },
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
    job: 'They ask the helper to go and do something and report back: find, gather, prepare, draft, check, compare, work out; or they ask the team to plan, discuss or figure out what to do',
    chat: 'Not work to go and do: a greeting, small talk, a thought, a question, or a request for an answer now',
  },
};
// A piece of work to go and do: can the one helper do it alone, or does it need several kinds of work together (founder, 16 Nov 2026: not every message to the Admin is a team discussion; the Admin is a helper too)? Unsure means alone.
export const TEAM_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'Can one helper do this piece of work on its own, or does it need several helpers with different skills working together?',
  criteria: {
    solo: 'One helper can do it by itself: a single lookup, check, comparison, calculation, draft, search or piece of research, even if it takes several steps',
    team: 'It needs different kinds of work together (for example research, then a quote, then a message to the client; or a whole process with documents, people, money and messages), OR the person asks the team to plan, discuss or figure it out together, OR it is open-ended ("what should we do about X", "figure out what to do")',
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
const JOBBERS: ChatAgent[] = ['sales', 'marketing', 'admin', 'secretary', 'research', 'accounting'];
export const UNSURE_TEXT = 'I am not sure who should take this yet. Could you tell me a little more about what you need?';

interface Msg { id: string; seq: number | string; created_at: Date | string; role: 'user' | 'agent'; content: string; label: string | null; agent: ChatAgent | null; thread_id: string | null; approval_id: string | null; author: string | null }
export interface Thread { id: string; title: string; agent: ChatAgent | null; client_id: string | null; created_by: string; created_at: Date | string; deleted_at?: Date | string | null }
const fail = (m: string): never => { throw new AccountError(m); };
const isAgent = (x: string): x is ChatAgent => (AGENTS as readonly string[]).includes(x);

// threadId null is the main conversation.
// A chat's own messages are asked for by chat (indexed), not by loading every message of every chat.
export const messages = async (a: Actor, threadId: string | null = null, withStates = false) =>
  (threadId ? await a.dal.find<Msg>('chat_messages', { thread_id: threadId }) : (await a.dal.find<Msg>('chat_messages')).filter((m) => !m.thread_id)).filter((m) => withStates || m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).map((m) => (m.agent ? { ...m, agent: canonicalAgent(m.agent) as ChatAgent } : m)); // earlier Strategy rows read as Admin
const say = (a: Actor, threadId: string | null, role: Msg['role'], content: string, agent: ChatAgent | null, label: 'question' | 'complete' | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label, agent, thread_id: threadId });

// A client's chat is seen only by those who may see that client (admins see all; see clients.ts).
export const threads = async (a: Actor) => {
  const seen = await visibleClientIds(a);
  return (await a.dal.find<Thread>('chat_threads')).filter((x) => !x.deleted_at && (!x.client_id || seen.has(x.client_id))).sort((x, y) => x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
};
export async function thread(a: Actor, id: string): Promise<Thread> {
  const t = (await a.dal.find<Thread>('chat_threads', { id }))[0];
  if (!t || t.deleted_at || (t.client_id && !(await visibleClientIds(a)).has(t.client_id))) fail('That conversation does not exist.');
  return t;
}
/** Delete a session (founder, 22 Nov 2026): it disappears from the lists and its team stops, but nothing is erased: the thread, its messages and the client stay, and the audit log keeps who did it. An admin, the person who started it or the person who handles the client may delete it. New mail from the client brings it back. */
export async function deleteSession(a: Actor, id: string): Promise<void> {
  const t = await thread(a, id);
  const handles = !!t.client_id && (await a.dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).some((x) => x.counterparty_id === t.client_id && x.profile_id === a.profileId && !x.revoked_at);
  if (a.role !== 'admin' && t.created_by !== a.profileId && !handles) fail('Only an admin, the person who started this session or the person who handles the client can delete it.');
  await a.dal.update('chat_threads', { deleted_at: new Date().toISOString() }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'chat.session_deleted', entity: `chat_thread:${id}`, after: { client: t.client_id } });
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

async function dispatch(a: Actor, d: ChatDeps, agent: ChatAgent, text: string, recorded: boolean, threadId: string | null, plan = false) {
  // Earlier turns of this conversation, without the message being answered. Every agent gets them.
  // Strategy saves the message itself; the others are saved just below.
  // What the helper reads of this chat is managed like a context window: everything so far, or the latest summary plus what came after (agents/context.ts).
  const turns = async (saved: boolean) => { const all = threadId ? await contextFor(a, threadId, d.writer, d.contextWindow) : []; return all.slice(0, saved ? (recorded ? -2 : -1) : undefined); };
  // A request to go and make something (a diagram, a document) is a job, not a planning chat: the planning chat has no tools and could only describe it. Jev decides which; a job goes on below, to the team
  // or to the helper with its tools, so the file is really made (founder, 16 Nov 2026).
  const asJob = agent === 'admin' && plan && d.team && threadId ? await decide(a, d.jev, 'routing', JOB_QUESTION, { request: text }) : null;
  if (agent === 'admin' && plan && !(asJob?.ok && asJob.label === 'job')) {
    const history = await turns(recorded);
    try { await strategyChat(a, text, d.writer, recorded, threadId, history); } catch (e) { if (e instanceof AccountError) throw e; throw new AccountError('The Admin agent could not be reached. Nothing was changed. Try again in a moment.'); }
    return;
  }
  if (!recorded) await say(a, threadId, 'user', text, agent);
  const history = await turns(true);
  if (d.team && threadId && JOBBERS.includes(agent)) {
    const k = await decide(a, d.jev, 'routing', JOB_QUESTION, { request: text });
    const together = k.ok && k.label === 'job' ? await decide(a, d.jev, 'routing', TEAM_QUESTION, { request: text }) : null;
    if (together?.ok && together.label === 'team' && d.noWork) return void await say(a, threadId, 'agent', 'That needs the whole team, and a typed message does not start team work here. Press "Call a briefing" to hand the team the goal.', 'admin'); // a client's workspace is directed by briefings (founder, 24 Nov 2026): typing here asks, answers and decides
    if (together?.ok && together.label === 'team') { // only work that needs several helpers starts a team discussion; anything else, the helper (the Admin included) does itself below
      const th = await thread(a, threadId);
      const notes = th.client_id ? (await listNotes(a, threadId)).map((n) => `- ${String(n.value)}`).join('\n') : '';
      const context = th.client_id ? `This is for the client "${th.title}".${notes ? `\nNotes in this client session:\n${notes}` : ''}` : undefined;
      // The Admin is first contact and coordinator for every job (founder, 16 Nov 2026): it brings the others in, and the team talks it through in this chat.
      await coordinate(a, d.team, threadId, text, { suggested: agent, context });
      return void await say(a, threadId, 'agent', `On it. I'm pulling the team in, and you'll see us talk it through right here. I'll post what we find, with the sources we really read.`, 'admin');
    }
  }
  // On the My business path, a message that may change the direction of the business is flagged to the Admin by Jev (plan/direction.ts), so it slows down instead of going along.
  return void await say(a, threadId, 'agent', await agentChat(a, agent, agent === 'admin' ? text + await directionNote(a, d.jev, text) : text, d.writer, history, d.team, threadId ?? undefined, !!(d.team && threadId)), agent);
}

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
  if (await decideFromChat(a, d, { threadId, text, client: !!open.client_id, all, saveUser: () => say(a, threadId, 'user', text, 'sales'), audit: () => audit(a, 'sales', 'jev', threadId) })) return { status: 'handled', agent: 'sales', routedBy: 'jev' };
  // Speed (founder, 13 Nov 2026: as close to instant as possible): the questions below do not depend on each other, so they are asked side by side. Routing is the one almost every
  // message needs, so it starts now; if another question turns out to act on the message, the routing answer is simply not used.
  const earlier = last?.role === 'agent' && last.label === 'question' && last.agent === null ? all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content : undefined; // after "tell me more", Jev sees the earlier message too, so a short answer can still be routed
  // A short message ("send it again", "same but 15%") means little alone: Jev also sees what the person said just before it, always, not only after a question.
  const before = earlier ?? (text.length < 60 ? all.slice(0, -1).reverse().find((m) => m.role === 'user')?.content.slice(0, 500) : undefined);
  const routed = decide(a, d.jev, 'routing', ROUTE_QUESTION, before ? { request: text, earlier: before } : { request: text });
  void routed.catch(() => undefined);
  const generic = !open.client_id && open.agent === null;
  const asking = last?.role === 'agent' && last.label === 'question' && last.agent === 'sales';
  const bulkAsked = generic && d.quoter ? decide(a, d.jev, 'routing', BULK_QUESTION, { request: text }) : undefined;
  const newAsked = generic && d.clientReader && !asking ? decide(a, d.jev, 'routing', NEW_CLIENT_QUESTION, { request: text }) : undefined;
  void bulkAsked?.catch(() => undefined); void newAsked?.catch(() => undefined);
  // The first choice (founder, 16 Nov 2026): is this a piece of work to go and do, or just a question or talk? Only work goes to a helper; the rest is answered in the chat, no job.
  const taskAsked = d.team && open.agent === null && !(last?.role === 'agent' && last.label === 'question') ? decide(a, d.jev, 'routing', JOB_QUESTION, before ? { request: text, earlier: before } : { request: text }) : undefined;
  void taskAsked?.catch(() => undefined);
  if (open.client_id) {
    const q = await decide(a, d.jev, 'routing', ACTION_QUESTION, before ? { request: text, earlier: before } : { request: text });
    // The helper just asked what it needs to make a quote ("which supplier?"). A reply that is not a new request of its own is the answer:
    // it is read together with what was asked before, so "alpha" is not lost. Jev unsure or down: nothing is assumed.
    // ...unless it is plainly a request for another helper ("research agent, find bitcoin prices"): that is a new request of its own, and goes where Jev's routing sends it (15 Nov 2026).
    const otherHelper = q.ok && q.label === 'other' && last?.role === 'agent' && last.label === 'question' && last.agent === 'sales' && !last.approval_id ? await routed.then((r) => r.ok && r.label !== 'sales', () => false) : false;
    if (d.quoter && q.ok && q.label === 'other' && !otherHelper && last?.role === 'agent' && last.label === 'question' && last.agent === 'sales' && !last.approval_id) {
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
      await audit(a, d.team && !asking ? 'admin' : 'sales', 'jev', threadId);
      // The Admin is first contact for a new client too (founder, 16 Nov 2026): it starts the team straight away, and Sales only asks for the details the record needs.
      if (d.team && !asking) {
        await say(a, threadId, 'agent', "A new client, nice. I'm pulling the team in, and you'll see us talk it through right here. Sales will ask you for the details the record needs.", 'admin');
        await coordinate(a, d.team, threadId, text, { context: 'This is a new client. No client record exists yet: this chat becomes their session once their name and an email address are known, and the Sales helper asks the person for those. Meanwhile find out what you can and plan the work.' });
      }
      await openClientFromChat(a, d.clientReader, threadId);
      return { status: 'handled', agent: d.team && !asking ? 'admin' : 'sales', routedBy: 'jev' };
    }
  }
  if (taskAsked) {
    const k = await taskAsked.catch(() => undefined);
    if (k?.ok && k.label === 'chat') {
      await say(a, threadId, 'user', text, null);
      const all2 = await contextFor(a, threadId, d.writer, d.contextWindow);
      await audit(a, 'admin', 'jev', threadId, 'not a piece of work, so it was answered in the chat');
      await say(a, threadId, 'agent', await talk(a, text, d.writer, all2.slice(0, -1), d.team, threadId), null);
      return { status: 'handled', agent: 'admin', routedBy: 'jev' };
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
  // Unsure: the Admin helper takes it (founder, 16 Nov 2026: unless a helper is named, everything goes to the Admin, who brings the team in).
  if (!r.ok) { await audit(a, 'admin', 'jev', threadId, `unsure, so the Admin helper took it: ${r.reason}`); await dispatch(a, d, 'admin', text, false, threadId); return { status: 'handled', agent: 'admin', routedBy: 'jev' }; }
  await dispatch(a, d, agent, text, false, threadId, plan);
  return { status: 'handled', agent, routedBy: 'jev' };
}

// Reads the whole chat so far for a name and an address. Missing either: ask for just that. Both: the chat becomes the client's session.
async function openClientFromChat(a: Actor, read: ClientReader, threadId: string): Promise<void> {
  const mine = (await messages(a, threadId)).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const email = mine.match(EMAIL)?.[0].toLowerCase();
  let name: string | undefined;
  try { name = (await read(mine))?.name?.trim() || undefined; } catch { name = undefined; }
  const ask = (m: string) => say(a, threadId, 'agent', m, 'sales', 'question');
  if (!name || !email) return void await ask(`Happy to set them up. I just need ${!name && !email ? 'their name and an email address' : !name ? 'their name' : 'an email address for them'}${name ? ` (I have the name ${name})` : email ? ` (I have the address ${email})` : ''}. ${!name && !email ? 'Could you send those over?' : 'Could you send it over?'}`);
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
/** The team's own chat (not about a client): where the helpers' states and the owner's messages to them show when no client is open. Made once. */
export async function teamThread(a: Actor): Promise<string> {
  const mine = (await a.dal.find<{ id: string; title: string | null; client_id: string | null; deleted_at: unknown }>('chat_threads')).find((x) => x.title === 'The team' && !x.client_id && !x.deleted_at);
  return mine?.id ?? newThread(a, { title: 'The team', agent: null });
}

export async function startSession(a: Actor, d: ChatDeps, text: string): Promise<string> {
  const t = text.trim();
  if (!t) fail('Write a message first.');
  if (t.length > 4000) fail('That message is too long. Please shorten it.');
  const id = await newThread(a, { title: t.replace(/\s+/g, ' ').slice(0, 60), agent: null });
  await send(a, d, t, id);
  return id;
}

