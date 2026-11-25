import type { Actor } from '../accounts/accounts.ts';
import type { ApprovalRow } from '../approvals/approvals.ts';
import { sendingOn } from '../chat/session.ts';
import { summaryLine } from './inbox.ts';

// Today's plan (founder, 13 Nov 2026): the previews waiting for "Do it" in the clients' chats (quotes, confirmations, follow-ups, replies, payment requests,
// orders to suppliers, requests for prices), gathered into ONE card with a tick box for each. The default is everything ticked and one button, so a routine
// morning is a single press; anything a person wants to read first is unticked, and each line links to its chat. Every item still goes through the ordinary
// "Do it" of its own client (same checks, same audit, the same emails when sending is on), so nothing here is a shortcut around approval: it is the same
// approval, pressed for several at once. Only items the person may decide appear.
export interface PlanItem { key?: string; approvalId: string; threadId: string; client: string; summary: string; outward: boolean; preview: string /* the preview text itself, for a small thumbnail */ }

export async function planItems(a: Actor, approvals: ApprovalRow[]): Promise<PlanItem[]> {
  const out: PlanItem[] = [];
  const sending = await sendingOn(a);
  const threads = await a.dal.find<{ id: string; client_id: string | null }>('chat_threads');
  const parties = new Map((await a.dal.find<{ id: string; name: string; email: string | null }>('counterparties')).map((c) => [c.id, c]));
  for (const ap of approvals) {
    if (ap.kind !== 'change' || (ap.status !== 'pending' && ap.status !== 'escalated')) continue;
    const ref = ap.proposal.source.ref ?? '';
    let clientId: string | undefined, to: string[] = [], what = 'quote';
    if (ref.startsWith('quote:')) { clientId = (await a.dal.find<{ client_id: string }>('quotes', { id: ref.slice(6) }))[0]?.client_id; if (clientId) to = [clientId]; }
    else if (ref.startsWith('message:')) {
      const c = (await a.dal.find<{ content: { client_id?: string; supplier_ids?: string[]; kind?: string } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content;
      what = c?.kind ?? 'message'; clientId = c?.client_id; to = c?.supplier_ids?.length ? c.supplier_ids : clientId ? [clientId] : [];
      if (c?.kind === 'meeting') clientId = undefined; // a meeting follow-up is not a client preview
    }
    const thread = clientId ? threads.find((t) => t.client_id === clientId)?.id : undefined;
    if (!clientId || !thread) continue;
    const same = out.findIndex((x) => x.key === `${clientId}|${what}`);
    if (same >= 0) out.splice(same, 1); // one card per client and kind: a second preview of the same thing replaces the first (the later one is the current one)
    out.push({ key: `${clientId}|${what}`, approvalId: ap.id, threadId: thread, client: parties.get(clientId)?.name ?? 'A client', summary: summaryLine(ap.proposal.change), preview: ap.proposal.change, outward: sending && to.some((id) => !!parties.get(id)?.email) });
  }
  return out;
}
