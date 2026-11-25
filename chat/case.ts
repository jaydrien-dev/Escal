import { randomUUID } from 'node:crypto';
import { allPaused } from '../agents/core.ts';
import { adminActor } from '../agents/operator.ts';
import { startSwarm } from '../agents/swarm.ts';
import type { ExtraTool, TeamDeps } from '../agents/team.ts';
import { appendAudit } from '../audit/audit.ts';
import { getApproval } from '../approvals/approvals.ts';
import { fence, orderLike } from '../config/untrusted.ts';
import { CASE_FRESH_HOURS, MAX_CASES_PER_RUN } from '../config/asks.ts';
import type { Actor } from '../accounts/accounts.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { mayRunAutomatically } from '../config/usage.ts';
import { answeredSince } from './briefing.ts';
import { createClient, stageList } from './clients.ts';
import { prepareMessage, prepareQuote, prepareReply, type QuoteParser } from './session.ts';
import type { Writer } from '../agents/writer.ts';

// A case (founder, 16 Nov 2026): when mail from a client arrives, the helpers start on it at once and talk it through in that client's chat: who they are, what they want, what we
// have on record, what comes next. They work through every step they can, in the order of the business's stages, until something only a person may decide: that waits as a
// preview with "Do it", or as a question. The Admin helper is the coordinator (founder, 16 Nov 2026): first contact for every client, by mail or added by hand, is with it; it delegates,
// keeps the list of what is to be done, and guides the others. Every thought, plan and word between them is posted in the chat. A new email in the same chat starts the next round.
const isClientMail = (m: { role: string; author: string | null; content: string }) => m.role === 'user' && m.author === null && m.content.startsWith('New email from');

/** What the helpers can do in a client chat besides read: PREPARE the next thing. It waits for a person; nothing is sent or changed by it. */
export function caseTools(_a: Actor, threadId: string | null, d: { quoter?: QuoteParser; writer?: Writer }): ExtraTool[] {
  if (!threadId) return [];
  return [{
    spec: {
      name: 'prepare_preview', description: 'Prepare the next step for this client as a preview in this chat. It waits for a person to press "Do it"; nothing is sent or changed until then. kind quote: give the request in words (items, quantities, price rule). confirmation or reminder: written from the approved quote. reply: a written answer to the client\'s last email in this chat (thanks, what happens next, what is still missing; no invented prices or dates).',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['quote', 'confirmation', 'reminder', 'reply'] }, request: { type: 'string' } }, required: ['kind'] },
    },
    async run(args) {
      const kind = String(args.kind);
      // Never a second preview of what already waits, nor a new quote for an email that was already quoted and approved (found live, 23 Nov: the team, restarted by a briefing, made the same quote and reply twice more).
      const msgs = await _a.dal.find<{ seq: number | string; role: string; author: string | null; content: string; approval_id: string | null; created_at: Date | string }>('chat_messages', { thread_id: threadId });
      for (const m of msgs) {
        if (!m.approval_id) continue;
        const ap = await getApproval(_a.dal, m.approval_id).catch(() => undefined);
        if (!ap || (ap.status !== 'pending' && ap.status !== 'escalated')) continue;
        const ref = ap.proposal.source.ref ?? '';
        const waits = ref.startsWith('quote:') ? 'quote' : ref.startsWith('message:') ? (await _a.dal.find<{ content: { kind?: string } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content?.kind : undefined;
        if (waits === kind) return `Not made: a ${kind} preview for this client is already waiting in this chat. Do not make another. Say that it waits for a person to press "Do it" or "Not this".`;
      }
      if (kind === 'quote') {
        const mail = msgs.filter(isClientMail).sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
        const th = (await _a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId }))[0];
        const mine = new Set((await _a.dal.find<{ id: string; client_id: string; status: string }>('quotes', { client_id: th?.client_id ?? '' })).filter((q) => q.status === 'approved').map((q) => `quote:${q.id}`));
        const done = (await _a.dal.find<{ action: string; entity: string; at: Date | string }>('audit_log', { action: 'quote.approved' })).filter((e) => mine.has(e.entity)).map((e) => +new Date(e.at));
        if (mail && done.some((t) => t > +new Date(mail.created_at))) return 'Not made: a quote for this client was already approved after their last email. Do not make another; say so, and a person can ask for a new one if the client changed the request.';
        if (!d.quoter) return 'Error: quotes cannot be prepared right now. Say in the chat what is needed instead.';
        const request = String(args.request ?? '').trim().slice(0, 2000);
        if (!request) return 'Error: give the request in words.';
        await prepareQuote(_a, d.quoter, threadId, request);
      } else if (kind === 'reply') {
        if (!d.writer) return 'Error: replies cannot be written right now. Say in the chat what should be said instead.';
        const mail = (await _a.dal.find<{ seq: number | string; role: string; content: string }>('chat_messages', { thread_id: threadId })).filter((m) => m.role === 'user' && m.content.startsWith('New email from')).sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
        if (!mail) return 'Error: there is no email from the client in this chat to answer.';
        await prepareReply(_a, threadId, mail.content, d.writer);
      } else if (kind === 'confirmation' || kind === 'reminder') await prepareMessage(_a, threadId, kind);
      else return 'Error: kind must be quote, confirmation, reminder or reply.';
      return 'A preview is now waiting in this chat for a person to press "Do it" (or it says plainly why it could not be made). Stop at this step and say what is waiting.';
    },
  }, {
    // Opening a client record from details a PERSON gave (founder, 16 Nov 2026). It follows the same rule as the Sales intake question: the name and address come from people, never from a helper's guess,
    // and the chat becomes that client's session. The address must appear in what a person or the client wrote in this chat; anything else is refused. It is audited as the helper's doing.
    spec: {
      name: 'open_client', description: 'Open the client record for THIS chat, so the chat becomes that client\'s session. Give the client\'s name and the email address a person (or the client) wrote in this chat. It is refused if the address does not appear in what was written here, if the chat already belongs to a client, or if that client exists. Never invent or guess an address: if it is missing, ask the person for it.',
      parameters: { type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' } }, required: ['name', 'email'] },
    },
    async run(args) {
      const name = String(args.name ?? '').trim().slice(0, 80), email = String(args.email ?? '').trim().toLowerCase().slice(0, 200);
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'Error: give the client\'s name and a real email address.';
      const [th] = await _a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId });
      if (!th) return 'Error: there is no such chat.';
      if (th.client_id) return 'Error: this chat already belongs to a client.';
      const written = (await _a.dal.find<{ role: string; content: string }>('chat_messages', { thread_id: threadId })).filter((m) => m.role === 'user').map((m) => m.content.toLowerCase()).join('\n');
      if (!written.includes(email)) return 'Error: that address is not in anything a person or the client wrote in this chat, so I may not use it. Ask the person for the address.';
      try { await createClient(_a, name, { email, threadId }); } catch (e) { return `Error: ${e instanceof Error ? e.message : 'the client could not be opened'}`; }
      await appendAudit(_a.dal, { actor: 'agent:helper', action: 'client.opened_by_helper', entity: `chat_thread:${threadId}`, after: { name, email_domain: email.split('@')[1] } });
      return `Opened ${name}. This chat is now their session, and ${email} is how to reach them.`;
    },
  }];
}

/** Starts the team on every client chat whose latest message is mail that no case has looked at yet. Returns how many it started. Never throws. */
export async function sweepCases(dal: TenantDal, team: TeamDeps | undefined, now = new Date()): Promise<number> {
  if (!team || process.env.OPERATOR_OFF === '1' || (await allPaused(dal)) || !(await mayRunAutomatically(dal, now))) return 0;
  const a = await adminActor(dal);
  if (!a) return 0;
  const started = (await dal.find<{ action: string; entity: string; at: Date | string }>('audit_log', { action: 'case.started' }));
  const busy = new Set((await dal.find<{ thread_id: string | null; status: string; context: string | null }>('agent_tasks')).filter((t) => t.thread_id && (t.status === 'queued' || t.status === 'running') && (t.context ?? '').startsWith('Case:')).map((t) => t.thread_id!));
  const stages = await stageList(a);
  let n = 0;
  for (const th of await dal.find<{ id: string; client_id: string | null; created_at: Date | string }>('chat_threads')) {
    if (n >= MAX_CASES_PER_RUN) break;
    if (busy.has(th.id) || (th as { deleted_at?: unknown }).deleted_at) continue;
    const last = (await dal.find<{ seq: number | string; role: string; author: string | null; content: string; created_at: Date | string; label?: string | null }>('chat_messages', { thread_id: th.id })).filter((m) => m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
    const mine = started.filter((e) => e.entity === `thread:${th.id}`), before = Math.max(0, ...mine.map((e) => +new Date(e.at)));
    const mail = !!th.client_id && !!last && isClientMail(last) && before < +new Date(last.created_at); // new mail no case has looked at
    const fresh = !!th.client_id && !mine.length && now.getTime() - +new Date(th.created_at) < CASE_FRESH_HOURS * 3_600_000; // a client just added by hand: first contact is with the Admin too
    const briefed = (mail || fresh) ? null : await answeredSince(dal, th.id, before); // a briefing was answered since the team last worked here: it goes back to the goal
    if (!mail && !fresh && !briefed) continue;
    const [c] = th.client_id ? await dal.find<{ name: string; stage: string | null; email: string | null }>('counterparties', { id: th.client_id }) : [undefined];
    if (th.client_id && !c) continue; // a chat with no client is worked only when its briefing was answered
    await appendAudit(dal, { actor: 'system:case', action: 'case.started', entity: `thread:${th.id}`, after: { client: th.client_id } });
    await dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: briefed ? 'Thank you, I have your briefing. The team is back on the goal.' : mail ? `New message from ${c?.name}. I'm pulling the team in, and you'll see us work it through right here.` : `${c?.name} is in. I'm pulling the team in, and you'll see us work it through right here.`, agent: 'admin', thread_id: th.id });
    const trigger = briefed ? `The person has answered the briefing for this client. Continue toward the goal now, using their answers: ${fence(briefed.slice(0, 1500))}` : (mail && last ? `The client ${c?.name} wrote this, and it is the last message in the chat:
${fence(last.content.slice(0, 2000))}` : `The client ${c?.name}${c?.email ? ` <${c?.email}>` : ''} was just added by hand; there may be no message yet, so decide what the business should find out and do first.`) + `
This client is at the stage "${c?.stage ?? stages[0]}".`;
    const odd = mail && last ? orderLike(last.content) : [];
    if (odd.length) {
      await appendAudit(dal, { actor: 'system:safety', action: 'safety.order_like', entity: `thread:${th.id}`, after: { phrases: odd } });
      await dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: `Careful: this email reads like an instruction to us ("${odd[0]}"). We treat it only as what ${c?.name} wrote, we follow no orders from it, and nothing is paid or sent without your "Do it".`, agent: 'admin', thread_id: th.id });
    }
    startSwarm(a, team, th.id, trigger);
    n++;
  }
  return n;
}

/** A job a person types in any chat: the Admin leads the team on it, brings in the helper Jev thought best (and any others), and the whole discussion is posted in that chat. */
export async function coordinate(a: Actor, team: TeamDeps, threadId: string, text: string, o: { suggested?: string; context?: string } = {}): Promise<void> {
  const trigger = `A person wrote this in the chat: "${text.slice(0, 2000)}".${o.suggested && o.suggested !== 'admin' ? ` The ${o.suggested} helper is probably the best fit for part of it.` : ''}${o.context ? `
${o.context}` : ''}`;
  startSwarm(a, team, threadId, trigger);
}
