import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { createClient } from './clients.ts';
import type { Writer } from '../agents/writer.ts';
import { mayRunAutomatically } from '../config/usage.ts';
import { placeMail } from './jobs.ts';
import { prepareQuote, prepareReply, type QuoteParser } from './session.ts';

// Mail from a client opens or joins a client session (founder, 8 Nov 2026). A client who writes in has a chat of their own with the email
// in it; one who is not a client of the business (or a supplier, a newsletter, an automatic notice) does not get one. Clients opened by hand
// are still possible. Whether a sender is a client is a typed decision, so Jev makes it: if Jev is unsure or down, nothing is opened and the
// mail stays as it is for a person to deal with. The platform never opens a session from a guess.
export const CLIENT_MAIL: JevQuestion = {
  type: 'choice',
  instructions: 'Is this email from a client, or someone who wants to become one, about an order, a quote or their business with us?',
  criteria: {
    client: 'From a client or a prospective client: an enquiry, a request for a quote, an order, a question about their order, a payment or a delivery',
    other: 'Anything else: a supplier, a newsletter, an automatic notice, a receipt, spam, or a message between our own team',
  },
};

// What a client's email needs (Phase 2). A typed decision, so Jev makes it; unsure or down means nothing is drafted and the mail waits for a person.
export const MAIL_NEEDS: JevQuestion = {
  type: 'choice',
  instructions: 'What does this email from a client need from us?',
  criteria: {
    enquiry: 'They ask for prices or a quote for goods or services',
    reply: 'They ask a question or make a request that needs an answer from us',
    none: 'Nothing is needed: a thank-you, an acknowledgement, an automatic notice, or information only',
  },
};
// Writes the drafts. Without it, mail still opens and joins sessions as before and nothing is drafted.
export interface DraftDeps { writer: Writer; quoter?: QuoteParser }

const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const nice = (address: string) => address.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export interface IncomingMail { sender: string | null; senderName?: string | null; subject?: string | null; text?: string | null; documentId: string; own: string[] }

// Returns what happened: 'opened' (a new client and chat), 'joined' (the mail went into an existing client's chat), or 'left' (nothing opened).
export async function intakeClientMail(dal: TenantDal, jev: Jev | undefined, m: IncomingMail, drafts?: DraftDeps): Promise<'opened' | 'joined' | 'left'> {
  const sender = m.sender?.toLowerCase();
  if (!sender || m.own.some((x) => x.toLowerCase() === sender)) return 'left'; // our own address: not a client
  const a = system(dal);
  let [client] = (await dal.find<{ id: string; email: string | null }>('counterparties', { type: 'client' })).filter((c) => c.email?.toLowerCase() === sender);
  let threadId: string | undefined;
  let opened = false;
  if (!client) {
    if (!jev) return 'left';
    // The words of the mail go to Jev too: a subject alone ("Quote for WIDGET-A") cannot tell a client from a newsletter, and Jev rightly came back unsure.
    const d = await decide(a, jev, 'routing', CLIENT_MAIL, { sender, subject: m.subject ?? '', text: (m.text ?? '').trim().slice(0, 1200) });
    if (!d.ok || d.label !== 'client') return 'left';
    const made = await createClient(a, m.senderName?.trim() || nice(sender), { email: sender, everyone: true });
    client = { id: made.clientId, email: sender };
    threadId = made.threadId;
    opened = true;
  }
  threadId ??= (await dal.find<{ id: string; client_id: string | null }>('chat_threads')).find((t) => t.client_id === client!.id)?.id;
  if (!threadId) return 'left';
  if ((await dal.find<{ deleted_at: Date | string | null }>('chat_threads', { id: threadId }))[0]?.deleted_at) await dal.update('chat_threads', { deleted_at: null }, { id: threadId }); // a deleted session comes back when the client writes again
  await dal.insert('chat_messages', {
    id: randomUUID(), role: 'user', author: null, thread_id: threadId, agent: null,
    content: `New email from ${m.senderName?.trim() || sender} <${sender}>${m.subject ? `\nSubject: ${m.subject.slice(0, 200)}` : ''}${m.text?.trim() ? `\n\n${m.text.trim().slice(0, 1500)}` : ''}\n\n(The original is stored as a source document (${m.documentId}); open it from Memory.)`,
  });
  await appendAudit(dal, { actor: 'system:mailbox', action: opened ? 'client.opened_from_email' : 'client.email_joined', entity: `counterparty:${client.id}`, source: `source_document:${m.documentId}`, after: { thread: threadId } });
  // The mail also finds its job (Session 13H): one open job per client, so it joins that job or starts one.
  try { await placeMail(a, client.id, { documentId: m.documentId, subject: m.subject, sender }); }
  catch (e) { await appendAudit(dal, { actor: 'system:mailbox', action: 'job.mail_failed', entity: `counterparty:${client.id}`, source: `source_document:${m.documentId}`, after: { error: String(e instanceof Error ? e.message : e).slice(0, 200) } }); }
  // Phase 2: a draft is waiting by the time someone opens the session. Capped by the daily ceiling for automatic work, and never sent from here.
  if (drafts && jev && m.text?.trim() && (await mayRunAutomatically(dal))) {
    try {
      const need = await decide(a, jev, 'routing', MAIL_NEEDS, { sender, subject: m.subject ?? '', text: m.text.slice(0, 2000) });
      if (need.ok && need.label === 'enquiry' && drafts.quoter) {
        await dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, thread_id: threadId, agent: 'sales', content: 'This email asks for prices. I will try to make a quote from it.' });
        await prepareQuote(a, drafts.quoter, threadId, m.text.slice(0, 2000));
        await appendAudit(dal, { actor: 'agent:sales', action: 'client.quote_read', entity: `counterparty:${client.id}`, source: `source_document:${m.documentId}` });
      } else if (need.ok && need.label === 'reply') await prepareReply(a, threadId, m.text, drafts.writer);
    } catch (e) { await appendAudit(dal, { actor: 'system:mailbox', action: 'client.draft_failed', entity: `counterparty:${client.id}`, source: `source_document:${m.documentId}`, after: { error: String(e instanceof Error ? e.message : e).slice(0, 200) } }); }
  }
  return opened ? 'opened' : 'joined';
}
