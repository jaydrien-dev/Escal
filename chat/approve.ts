import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { unsupportedFigures } from '../agents/checks.ts';
import { draftClientMessage } from '../agents/sales.ts';
import { reject, getApproval } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type JevQuestion } from '../decisions/jev.ts';
import type { ChatDeps } from './chat.ts';
import { bulkWaiting, doAll, doIt, draftText, notThis, prepareQuote, waitingApprovals } from './session.ts';

// Deciding from the chat (founder, 13 Nov 2026): a person can answer a card that is waiting in this chat by saying so ("yes", "send it", "not this",
// "make it 15%") instead of pressing the button. It is the same decision as the button, by the same people, with the same checks and the same audit
// trail; nothing here is a helper deciding. Whether a message is a yes, a no, a change or neither is a typed decision, so Jev makes it: unsure or
// down means the message is treated as an ordinary message and nothing is decided. A card is only read this way while it is one of the last few
// messages, so an old "yes" never approves something that was shown long ago.
export const APPROVAL_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'A helper has just shown this person something that waits for their decision. Is the message answering it?',
  criteria: {
    approve: 'Yes, go ahead with what is waiting: "yes", "do it", "approved", "send it", "looks good", "go"',
    decline: 'No, do not do what is waiting: "no", "not this", "cancel", "scrap it", "do not send"',
    change: 'They want what is waiting changed before it goes: a different number, price, markup, item or wording',
    other: 'Anything else: a question, a new request of its own, a note, or conversation',
  },
};

const RECENT = 8; // a waiting card only counts while it is among the last messages of the chat
interface M { role: 'user' | 'agent'; content: string; approval_id: string | null }
const post = (a: Actor, threadId: string, content: string, approvalId?: string) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content, label: null, agent: 'sales', thread_id: threadId, approval_id: approvalId ?? null });

// Returns true when the message was dealt with here (the caller must not route it again).
export async function decideFromChat(a: Actor, d: ChatDeps, o: { threadId: string; text: string; client: boolean; all: M[]; saveUser: () => Promise<unknown>; audit: () => Promise<unknown> }): Promise<boolean> {
  const recent = new Set(o.all.slice(-RECENT).map((m) => m.approval_id).filter((x): x is string => !!x));
  const waiting = [...(o.client ? await waitingApprovals(a, o.threadId) : await bulkWaiting(a, o.threadId))].filter((id) => recent.has(id));
  if (!waiting.length) return false;
  const r = await decide(a, d.jev, 'routing', APPROVAL_QUESTION, { request: o.text });
  if (!r.ok || r.label === 'other') return false;
  await o.saveUser();
  await o.audit();
  const note = (action: string, extra: object = {}) => appendAudit(a.dal, { actor: a.profileId, action, entity: `chat_thread:${o.threadId}`, after: { read_as: r.label, cards: waiting, ...extra } });
  const say = (m: string, approvalId?: string) => post(a, o.threadId, m, approvalId);
  if (waiting.length > 1) { await say(`${waiting.length} things are waiting here, so I will not guess which one you mean. Press the button on the one you want.`); return true; }
  const id = waiting[0];
  try {
    if (r.label === 'approve') { if (o.client) await doIt(a, o.threadId, id, d.sender); else await doAll(a, o.threadId, id, d.sender); }
    else if (r.label === 'decline') {
      if (o.client) await notThis(a, o.threadId, id, o.text);
      else { await say('To turn one down, open that client\'s chat and say so there. I did not decline anything here.'); return true; }
    } else if (!o.client) { await say('To change one, open that client\'s chat and say what to change there. I did not change anything here.'); return true; }
    else await change(a, d, o.threadId, id, o.text, say, o.all);
    await note('approval.decided_in_chat'); // only once it went through: the decision itself is audited by the approval, this says it was asked for in the chat
  } catch (e) {
    if (!(e instanceof AccountError)) throw e;
    await note('approval.chat_decision_refused', { reason: e.message.slice(0, 200) });
    await say(`I could not do that: ${e.message}. Nothing was changed.`);
  }
  return true;
}

// "Change it": the card is replaced by a new one made with the change, and the old one is closed as replaced. The old one is only closed once the new one
// exists, so a change that cannot be made leaves the original waiting. A quote is made again by the usual price rules (what was asked before plus the
// change); a message is rewritten by the writer, which may touch only what was asked, and any figure that is not in the old text or the request is flagged.
async function change(a: Actor, d: ChatDeps, threadId: string, approvalId: string, text: string, say: (m: string, approvalId?: string) => Promise<unknown>, all: M[]) {
  const ap = await getApproval(a.dal, approvalId);
  const ref = ap.proposal.source.ref;
  const replace = () => reject(a, approvalId, 'Replaced by a changed version, asked for in the chat.');
  if (ref.startsWith('quote:')) {
    if (!d.quoter) return void await say('Quotes are not connected here, so I could not change it. Nothing was changed.');
    const asked = [...all].filter((m) => m.role === 'user').slice(-4).map((m) => m.content);
    const before = await waitingApprovals(a, threadId);
    await prepareQuote(a, d.quoter, threadId, `${asked.join('\n')}\nChange, which replaces anything above it that disagrees: ${text}`.slice(-4000));
    if ([...(await waitingApprovals(a, threadId))].some((x) => !before.has(x))) await replace(); // a new preview exists: the old one is closed
    return;
  }
  const out = ref.startsWith('message:') ? (await a.dal.find<{ content: { client_id: string; kind: string; quote_id: string; text: string } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content : undefined;
  const old = await draftText(a, threadId, approvalId);
  if (!out || !old || !['confirmation', 'reminder', 'update', 'followup', 'reply', 'meeting', 'payment_request', 'checkin', 'renewal'].includes(out.kind)) return void await say('I can only change this from its card. Nothing was changed.');
  const revised = (await d.writer.write('Rewrite the message below, changing only what the person asks for. Keep everything else, including every number, name and date, exactly as written. Reply with the whole revised message and nothing else.', `Message:\n${old}\n\nWhat to change: ${text}`)).trim();
  if (!revised) return void await say('I could not make that change. Nothing was changed.');
  const r = await draftClientMessage(a, { clientId: out.client_id, kind: out.kind as 'confirmation', quoteId: out.quote_id, text: revised });
  await replace();
  const odd = unsupportedFigures(revised, `${old}\n${text}`);
  await say(`Here is the changed version, not done yet:\n\n${revised}\n\n${odd.length ? `Check: ${odd.join(', ')} ${odd.length > 1 ? 'are' : 'is'} not in the earlier text or in what you asked for.\n\n` : ''}"Do it" approves this text. The earlier one was left.`, r.approvalId);
}
