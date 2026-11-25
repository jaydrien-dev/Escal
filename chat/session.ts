import type { TenantDal } from '../tenancy/dal.ts';
import { mailboxOutbox } from '../integrations/send.ts';
import '../marketing/publish.ts'; // registers what happens when a post is approved
import '../plan/plan.ts'; // registers what happens when a change of direction is approved
import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { approve, createApproval, edit, getApproval, onApproved, reject } from '../approvals/approvals.ts';
import { draftClientMessage, draftQuote, draftSupplierMessage, releaseQuote, type QuoteLine } from '../agents/sales.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem, listItems, type Item } from '../memory/memory.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { requireAdmin } from '../accounts/accounts.ts';
import { isEnabled, setFlag } from '../config/flags.ts';
import { PRICE_STALE_DAYS } from '../config/asks.ts';
import { listMailboxes } from '../integrations/mailbox.ts';
import { registerPlatformFacts } from '../agents/brief.ts';
import { onPricesAdded } from '../extraction/priceproposal.ts';
import { writeClientReply } from '../agents/chat.ts';
import { checkLine } from '../agents/checks.ts';
import type { Writer } from '../agents/writer.ts';
import { LOST, canSeeClient, getClient, stageList, visibleClientIds } from './clients.ts';
import { attach, moveClient } from './jobs.ts';

// Inside a client session (founder, 8 Nov 2026): small jobs, notes only this session reads, and the one-step way to act. The employee
// says what they want in the chat ("quote him 500 of widget-a at 12% over cost"); the helper shows a preview of exactly what it would do;
// one button, "Do it", does it. The person who handles the client decides; an admin can see and decide everything.
const fail = (m: string): never => { throw new AccountError(m); };

// A client's chat the person may see; anything else reads as missing.
interface ThreadRow { id: string; title: string; client_id: string }
async function sessionThread(a: Actor, threadId: string): Promise<ThreadRow> {
  const th = (await a.dal.find<{ id: string; title: string; client_id: string | null }>('chat_threads', { id: threadId }))[0];
  if (!th?.client_id || !(await canSeeClient(a, th.client_id))) return fail('That conversation does not exist.');
  return th as ThreadRow;
}

const post = (a: Actor, threadId: string, role: 'user' | 'agent', content: string, approvalId?: string, label: 'question' | null = null) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label, agent: 'sales', thread_id: threadId, approval_id: approvalId ?? null });

// --- Small jobs and notes inside a session ------------------------------------------------------------------------------------
export interface SessionJob { id: string; title: string; status: 'open' | 'done' }
export async function listJobs(a: Actor, threadId: string): Promise<SessionJob[]> {
  await sessionThread(a, threadId);
  return (await a.dal.find<SessionJob & { created_at: string }>('session_jobs', { thread_id: threadId })).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
}
export async function addJob(a: Actor, threadId: string, title: string): Promise<void> {
  await sessionThread(a, threadId);
  const t = title.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!t) fail('Say what the job is.');
  const id = randomUUID();
  await a.dal.insert('session_jobs', { id, thread_id: threadId, title: t, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'session_job.added', entity: `chat_thread:${threadId}`, after: { job: id } });
}
export async function finishJob(a: Actor, threadId: string, jobId: string): Promise<void> {
  await sessionThread(a, threadId);
  const n = await a.dal.update('session_jobs', { status: 'done', done_by: a.profileId, done_at: new Date().toISOString() }, { id: jobId, thread_id: threadId, status: 'open' });
  if (!n) fail('That job is not open.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'session_job.done', entity: `chat_thread:${threadId}`, after: { job: jobId } });
}

// A note for this session only. It is memory (a source, a trust label, the privacy check, Jev's tier), but only this session reads it.
export async function addNote(a: Actor, jev: Jev, threadId: string, text: string): Promise<{ status: string }> {
  const th = await sessionThread(a, threadId);
  const t = text.trim().slice(0, 1000);
  if (!t) fail('Write the note first.');
  const r = await addItem(a, jev, { type: 'observation', entityKey: th.title, field: 'note', value: t, sourceReference: `chat_thread:${threadId}` }, { sessionId: threadId });
  return { status: r.status };
}
// Shares a session note with the whole business. It is a new proposal in the usual memory pipeline (Jev's tier, the privacy check, the
// Inbox approval), with this session as its source; the note itself stays where it is.
export async function promoteNote(a: Actor, jev: Jev, threadId: string, itemId: string): Promise<{ status: string }> {
  const th = await sessionThread(a, threadId);
  const note = (await listNotes(a, threadId)).find((n) => n.id === itemId) ?? fail('That note is not in this session.');
  const r = await addItem(a, jev, { type: 'observation', entityKey: th.title, field: 'note', value: note.value, sourceReference: `memory_item:${note.id}` });
  await appendAudit(a.dal, { actor: a.profileId, action: 'session_note.shared', entity: `chat_thread:${threadId}`, after: { note: note.id, proposed: r.id } });
  return { status: r.status };
}
export async function listNotes(a: Actor, threadId: string): Promise<Item[]> {
  await sessionThread(a, threadId);
  return (await listItems(a, { type: 'observation' }, threadId)).filter((i) => i.thread_id === threadId && i.status !== 'rejected' && i.status !== 'superseded');
}

// --- Say it, preview it, do it --------------------------------------------------------------------------------------------------
// The model only reads the request into a few typed fields (which item, how many, what markup or price). It never picks a price: every
// line must match a price on record, and anything unclear stops with a plain reason instead of a guess.
// A line is either an item on record (`item` is exactly one of them) or a one-off (`custom`: what it is, as the person wrote it, with the price and maybe the cost they said).
export interface ParsedLine { item: string; custom?: boolean; quantity?: number; markup?: number; sell?: number; cost?: number; currency?: string }
// `currency`: the currency the person asked the whole quote to be in ("in MYR"), only if they said so.
export type QuoteParser = (text: string, items: string[]) => Promise<{ lines: ParsedLine[]; currency?: string } | null>;

interface PriceRow { id: string; item: string; value: string | number; currency: string; unit: string | null; valid_from: Date | string | null; valid_to: Date | string | null; counterparty_id: string; confirmed_at?: Date | string }
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

// A supplier is named by its whole name, or by its distinctive words ("alpha" for "Supplier Alpha"); generic words do not count.
const GENERIC = new Set(['supplier', 'suppliers', 'ltd', 'sdn', 'bhd', 'co', 'company', 'inc', 'llc', 'trading', 'the', 'and', 'limited', 'corp', 'enterprise', 'enterprises']);
const mentions = (text: string, name: string) => {
  const t = text.toLowerCase(), n = name.toLowerCase();
  if (t.includes(n)) return true;
  const words = new Set(t.match(/[a-z0-9]+/g));
  const key = n.match(/[a-z0-9]+/g)?.filter((w) => !GENERIC.has(w)) ?? [];
  return key.length > 0 && key.every((w) => words.has(w));
};

// A question a person can answer with one tap (the chat draws this as buttons: web/rich.ts). Tapping sends the option as their message.
const FENCE = '```';
const choicesBlock = (q: string, options: string[]) => (options.length >= 2 ? `\n${FENCE}choices\n${q}\n${options.slice(0, 8).map((o) => `- ${o}`).join('\n')}\n${FENCE}` : '');
// What a person can tap when a quote needs a markup: what the business has set as its minimum, and the markup of this client's last quote. Only real values, never a guess.
async function markupOptions(a: Actor, clientId: string): Promise<string[]> {
  const min = (((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null }).margin_threshold;
  const at = new Map((await a.dal.find<{ entity: string; at: Date | string }>('audit_log', { action: 'quote.drafted' })).map((e) => [e.entity, +new Date(e.at)]));
  const last = (await a.dal.find<{ id: string; status: string; margin: string | number | null }>('quotes', { client_id: clientId })).filter((q) => q.status !== 'rejected' && q.margin !== null)
    .sort((x, y) => (at.get(`quote:${y.id}`) ?? 0) - (at.get(`quote:${x.id}`) ?? 0))[0];
  const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
  return [...(typeof min === 'number' ? [`At ${pct(min)} over cost (your minimum)`] : []), ...(last ? [`At ${pct(Number(last.margin))} over cost (same as their last quote)`] : [])];
}

// What was really charged before for something like this one-off (founder, 14 Nov 2026): from quotes already made for anyone, newest first, at most three different prices,
// each with the client and the day. Only recorded prices, never a guess and never a cost or margin. "Like it" is the same words, or a shared word of four letters or more.
const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !GENERIC.has(w)));
export async function pastPrices(a: Actor, item: string): Promise<{ sell: number; currency: string; note: string }[]> {
  const mine = item.trim().toLowerCase(), mw = words(item);
  const at = new Map((await a.dal.find<{ entity: string; at: Date | string }>('audit_log', { action: 'quote.drafted' })).map((e) => [e.entity, +new Date(e.at)]));
  const names = new Map((await a.dal.find<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
  const seen = new Set<string>(), out: { sell: number; currency: string; note: string; when: number }[] = [];
  const quotes = (await a.dal.find<{ id: string; client_id: string; status: string; items: { item: string; sell: number; currency: string }[] }>('quotes')).filter((q) => q.status !== 'rejected')
    .sort((x, y) => (at.get(`quote:${y.id}`) ?? 0) - (at.get(`quote:${x.id}`) ?? 0));
  for (const q of quotes) for (const l of q.items) {
    const same = l.item.trim().toLowerCase() === mine || [...words(l.item)].some((w) => mw.has(w));
    const key = `${l.sell}${l.currency}`;
    if (!same || seen.has(key) || out.length >= 3) continue;
    seen.add(key);
    const when = at.get(`quote:${q.id}`);
    out.push({ sell: l.sell, currency: l.currency, when: when ?? 0, note: `${money(l.sell)} ${l.currency} for ${names.get(q.client_id) ?? 'a client'}${when ? `, ${new Date(when).toISOString().slice(0, 10)}` : ''}${l.item.trim().toLowerCase() === mine ? '' : ` (as "${l.item.slice(0, 40)}")`}` });
  }
  return out;
}

export async function prepareQuote(a: Actor, parse: QuoteParser, threadId: string, text: string, now = new Date()): Promise<void> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const say = (m: string, approvalId?: string, label: 'question' | null = null) => post(a, threadId, 'agent', m, approvalId, label);
  const prices = await a.dal.find<PriceRow>('prices');
  const known = [...new Set(prices.map((p) => p.item))];
  const suppliers = new Map((await a.dal.find<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
  const parsed = await parse(text, known); // with nothing on record it can still read a one-off line
  if (!parsed?.lines.length) return void await say(`I could not tell what to quote. Say what it is, how many, and the price, for example "1 of delivery to the north office at 120 USD", or, for something on the price list, how much over cost, for example "${known.length ? `500 of ${known[0]}` : '500 of item-a'} at 12% over cost".${known.length ? ` On the price list: ${known.slice(0, 8).join(', ')}${known.length > 8 ? ' and more' : ''}.` : ''} Anything that is not on the price list can be quoted as a one-off: just tell me its price.`, undefined, 'question');
  const today = now.toISOString().slice(0, 10);
  const lines: QuoteLine[] = [], problems: string[] = [], old: string[] = [], offers: string[] = [], customs: ParsedLine[] = [], curs = new Set<string>();
  for (const l of parsed.lines) {
    if (l.custom) { customs.push(l); continue; } // handled below, once the currencies of the lines on record are known
    const rows = prices.filter((p) => p.item.toLowerCase() === l.item.toLowerCase() && (!day(p.valid_from) || day(p.valid_from)! <= today) && (!day(p.valid_to) || day(p.valid_to)! >= today));
    if (!rows.length) { problems.push(`There is no price on record for ${l.item} that is valid today.`); continue; }
    let use = rows;
    if (rows.length > 1) { // naming the supplier ("from Supplier Gamma") picks one; otherwise it is asked, never guessed
      const named = rows.filter((p) => suppliers.get(p.counterparty_id) && mentions(text, suppliers.get(p.counterparty_id)!));
      if (named.length === 1) use = named;
      else {
        const names = [...new Set(rows.map((p) => suppliers.get(p.counterparty_id) ?? 'a supplier'))];
        problems.push(`There is more than one price on record for ${l.item}, from ${names.join(' and ')}. Say which supplier.`);
        offers.push(choicesBlock(`Which supplier for ${l.item}?`, names.map((n) => `from ${n}`)));
        continue;
      }
    }
    if (l.sell === undefined && l.markup === undefined) {
      problems.push(`For ${l.item}, say the price to quote or how much over cost.`);
      const tries = await markupOptions(a, th.client_id);
      if (tries.length) offers.push(choicesBlock(`How should I price ${l.item}?`, tries));
      continue;
    }
    if (use[0].confirmed_at && now.getTime() - new Date(use[0].confirmed_at).getTime() > PRICE_STALE_DAYS * 86_400_000) old.push(l.item);
    curs.add(use[0].currency);
    lines.push({ item: l.item, priceId: use[0].id, quantity: l.quantity, ...(l.sell !== undefined ? { sell: l.sell } : { markup: l.markup }) });
  }
  // One-off lines: something with no price on record, priced by the person (founder, 13 Nov 2026: a lot of work is ad hoc). The currency is what they said, else the one
  // the other lines are in, else the only currency this business has on record; otherwise it is asked, never assumed.
  const only = new Set(prices.map((p) => p.currency));
  for (const l of customs) {
    const cur = (l.currency ?? (curs.size === 1 ? [...curs][0] : only.size === 1 ? [...only][0] : undefined))?.toUpperCase();
    if (l.sell === undefined || !(l.sell > 0)) {
      const past = await pastPrices(a, l.item);
      problems.push(`"${l.item}" is not on the price list, so I need your price for it (and what it costs you, if you want the margin worked out). Quote it as a one-off by telling me the price, for example "at 120 USD, cost 90".${past.length ? ` Earlier quotes for something like it: ${past.map((p) => p.note).join('; ')}. Tap one to use that price again.` : ''}`);
      offers.push(choicesBlock(`"${l.item.slice(0, 60)}" has no price on record. What now?`, [...past.map((p) => `${l.quantity ?? 1} of ${l.item.slice(0, 60)} at ${p.sell} ${p.currency}`), `Ask the suppliers for a price on ${l.item.slice(0, 40)}`, 'I will give the price myself']));
      continue;
    }
    if (!cur || !/^[A-Z]{3}$/.test(cur)) { problems.push(`In which currency is the price for "${l.item}"?`); continue; }
    curs.add(cur);
    lines.push({ item: l.item, quantity: l.quantity, sell: l.sell, adhoc: { cost: l.cost, currency: cur, source: `chat_thread:${threadId}`, by: a.profileId } });
  }
  if (problems.length) return void await say(`I did not make a quote. ${problems.join(' ')}${offers[0] ?? ''}`, undefined, 'question');
  // One currency for the quote when the person asked for one, or when the lines are in different ones (then the first line's): converted at the rate an admin set, never a guessed one.
  const asked = parsed.currency && /^[A-Za-z]{3}$/.test(parsed.currency) ? parsed.currency.toUpperCase() : undefined;
  const r = await draftQuote(a, { clientId: th.client_id, lines, currency: asked ?? (curs.size > 1 ? [...curs][0] : undefined) }, now);
  if (r.status === 'incomplete') return void await say(`I did not make a quote. ${r.problems.join(' ')}`, undefined, 'question');
  await attach(a, th.client_id, 'quote', r.quoteId, `quote:${r.quoteId}`);
  const [q] = await a.dal.find<{ items: { item: string; sell: number; quantity: number; currency: string; unit: string | null }[] }>('quotes', { id: r.quoteId });
  const verdict = r.check.status === 'below' ? ' This is BELOW your margin threshold.' : r.check.status === 'threshold_not_set' ? ' No margin threshold is set, so it is yours to judge.' : '';
  const pct = r.margin === null ? 'unknown' : `${(r.margin * 100).toFixed(1)}%`;
  await say(`Here is the quote${r.code ? ` ${r.code}` : ''} for ${client.name}, not done yet:\n${describe(q, true)}\nTotal ${totalOf(q)}. Margin ${pct} over cost.${verdict}${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}${old.length ? ` The price for ${old.join(', ')} was last confirmed over ${PRICE_STALE_DAYS} days ago: check it is still right.` : ''}\n"Do it" approves this quote and moves ${client.name} to Quoted. ${await sendNote(a)}`, r.approvalId);
}

// "Same as last time": the items, quantities and prices of this client's most recent quote that was not turned down, made again as a new preview. It goes
// through the same price rules as any quote (a price valid today, one supplier, margin against the threshold), so a changed cost shows up in the preview.
export async function prepareRepeat(a: Actor, threadId: string, now = new Date(), fallback?: QuoteParser): Promise<void> {
  const th = await sessionThread(a, threadId);
  const mine = (await a.dal.find<{ id: string; status: string; items: { item: string; quantity: number; sell: number }[] }>('quotes', { client_id: th.client_id })).filter((q) => q.status !== 'rejected' && q.items.length);
  const at = new Map((await a.dal.find<{ entity: string; at: Date | string }>('audit_log', { action: 'quote.drafted' })).map((e) => [e.entity, +new Date(e.at)]));
  const last = mine.sort((x, y) => (at.get(`quote:${y.id}`) ?? 0) - (at.get(`quote:${x.id}`) ?? 0))[0];
  // No saved quote, but the person asked for one earlier in this chat (a helper may have only written it as text): quote from what they said, as a real preview.
  if (!last && fallback) {
    const said = (await a.dal.find<{ seq: number | string; role: string; content: string }>('chat_messages', { thread_id: threadId })).filter((m) => m.role === 'user').sort((x, y) => Number(x.seq) - Number(y.seq)).slice(-5, -1).map((m) => m.content);
    if (said.length) return await prepareQuote(a, fallback, threadId, said.join('\n').slice(-4000), now);
  }
  if (!last) return void await post(a, threadId, 'agent', 'There is no earlier quote for this client to repeat. Say what to quote, for example "quote 100 of WIDGET-A at 12% over cost".', undefined, 'question');
  await prepareQuote(a, async () => ({ lines: last.items.map((l) => ({ item: l.item, quantity: l.quantity, sell: l.sell })) }), threadId, 'the same as last time', now);
}

// The card for this client, still waiting: a quote or a message to them. Anything else reads as missing.
type MsgKind = 'quote' | 'confirmation' | 'reminder' | 'update' | 'followup' | 'reply' | 'meeting' | 'payment_request' | 'supplier_order' | 'rfq' | 'supplier_chase' | 'checkin' | 'renewal';
async function pending(a: Actor, threadId: string, approvalId: string) {
  const th = await sessionThread(a, threadId);
  const ap = await getApproval(a.dal, approvalId).catch(() => undefined);
  const ref = ap?.proposal.source.ref ?? '';
  let clientId: string | undefined, kind: MsgKind = 'quote', quoteId = '', text = '', supplierIds: string[] = [], orderId: string | null = null;
  if (ref.startsWith('quote:')) { quoteId = ref.slice(6); clientId = (await a.dal.find<{ client_id: string }>('quotes', { id: quoteId }))[0]?.client_id; }
  else if (ref.startsWith('message:')) {
    const c = (await a.dal.find<{ content: { client_id: string; kind: MsgKind; quote_id: string; text: string; supplier_ids?: string[]; order_id?: string | null } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content;
    clientId = c?.client_id; kind = c?.kind ?? 'confirmation'; quoteId = c?.quote_id ?? ''; text = c?.text ?? ''; supplierIds = c?.supplier_ids ?? []; orderId = c?.order_id ?? null;
  }
  if (!ap || clientId !== th.client_id) return fail('That is not for this client.');
  if (ap.status !== 'pending' && ap.status !== 'escalated') return fail('That has already been dealt with.');
  return { kind, quoteId, text, supplierIds, orderId, client: await getClient(a, th.client_id) };
}

// `mark` adds a note to one-off lines (for the person deciding); the text that goes to the client never has it.
const describe = (q: { items: { item: string; sell: number; quantity: number; currency: string; unit: string | null; adhoc?: boolean }[] }, mark = false) =>
  q.items.map((l) => `- ${l.quantity} × ${l.item} at ${money(l.sell)} ${l.currency}${l.unit ? ` per ${l.unit}` : ''}${mark && l.adhoc ? ' (one-off, not from the price book)' : ''}`).join('\n');
const totalOf = (q: { items: { sell: number; quantity: number; currency: string }[] }) => `${money(q.items.reduce((s, l) => s + l.sell * l.quantity, 0))} ${q.items[0].currency}`;

// An order confirmation or a payment reminder, from the latest approved quote of this client. Fixed wording; no model writes it.
export async function prepareMessage(a: Actor, threadId: string, kind: 'confirmation' | 'reminder'): Promise<void> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const say = (m: string, approvalId?: string) => post(a, threadId, 'agent', m, approvalId);
  const quotes = (await a.dal.find<{ id: string; client_id: string; status: string; items: Parameters<typeof describe>[0]['items'] }>('quotes')).filter((q) => q.client_id === th.client_id && q.status === 'approved');
  const order = (await a.dal.find<{ action: string; entity: string }>('audit_log')).filter((e) => e.action === 'quote.approved').map((e) => e.entity.slice(6));
  const q = [...quotes].sort((x, y) => order.indexOf(y.id) - order.indexOf(x.id))[0];
  if (!q) return void await say(`There is no approved quote for ${client.name} yet, so I cannot write that. Ask for the quote first.`);
  const text = kind === 'confirmation'
    ? `Dear ${client.name},\n\nThank you for your order. This confirms:\n${describe(q)}\nTotal: ${totalOf(q)}.\n\nPlease tell us if anything here is not right.`
    : `Dear ${client.name},\n\nA friendly reminder that payment of ${totalOf(q)} for this order is still outstanding:\n${describe(q)}\n\nIf you have already paid, please ignore this note and tell us the date so we can update our records.`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind, quoteId: q.id, text });
  await say(`Here is the ${kind === 'confirmation' ? 'order confirmation' : 'payment reminder'}${r.code ? ` ${r.code}` : ''} for ${client.name}, not done yet:\n\n${text}\n\n"Do it" approves this text${kind === 'confirmation' ? ` and moves ${client.name} to Confirmed` : ''}. ${await sendNote(a)}`, r.approvalId);
}

// A quiet quote (Phase 1): fixed wording from the approved quote, no model. It is a draft with a card and one button like every other message.
export async function prepareFollowUp(a: Actor, threadId: string, quoteId: string): Promise<{ approvalId: string }> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const [q] = await a.dal.find<Parameters<typeof describe>[0]>('quotes', { id: quoteId, client_id: th.client_id, status: 'approved' });
  if (!q) return fail('There is no approved quote to follow up.');
  const text = `Dear ${client.name},

We sent you this quote and have not heard back yet:
${describe(q)}
Total: ${totalOf(q)}.

Please tell us if you would like to go ahead, or if you would like anything changed.`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'followup', quoteId, text });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'client.followup_drafted', entity: `counterparty:${th.client_id}`, source: `quote:${quoteId}`, after: { quote: quoteId, approval: r.approvalId } });
  await post(a, threadId, 'agent', `${client.name} has not replied to the quote. Here is a follow-up, not done yet:

${text}

"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
  return r;
}

// --- Chasing (founder, 14 Nov 2026) -------------------------------------------------------------------------------------------------------
// Things that wait on someone else get a prepared nudge. Each is fixed wording (no model), a draft with the usual card and one button, in the chat of the client it is
// about; the choosing of WHAT to chase is in chat/chase.ts and agents/admin.ts. Nothing here sends, and none of it repeats without a limit.

// A friendly check-in with a client who has ordered regularly and has been silent for a while.
export async function prepareCheckIn(a: Actor, threadId: string, lastOrder: string): Promise<{ approvalId: string }> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const text = `Dear ${client.name},\n\nIt has been a while since your last order with us (${lastOrder}). We would be glad to help again: tell us if there is anything you need, or if what you need has changed.\n\nThank you.`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'checkin', quoteId: '', text });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'chase.checkin_prepared', entity: `counterparty:${th.client_id}`, after: { last_order: lastOrder, approval: r.approvalId } });
  await post(a, threadId, 'agent', `${client.name} has ordered regularly and has not been in touch for a while. Here is a friendly check-in, not done yet:\n\n${text}\n\n"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
  return r;
}

// A reminder to a supplier whose order has had no answer. It sits in the chat of the client the order is for; the order itself is not changed.
export async function prepareSupplierChase(a: Actor, orderId: string): Promise<{ approvalId: string } | null> {
  const [o] = await a.dal.find<SupplierOrderRow>('supplier_orders', { id: orderId });
  const threadId = o && (await a.dal.find<{ id: string }>('chat_threads', { client_id: o.client_id }))[0]?.id;
  const supplier = o && (await a.dal.find<{ id: string; name: string }>('counterparties', { id: o.supplier_id }))[0];
  if (!o || !threadId || !supplier) return null;
  const client = await getClient(a, o.client_id);
  const sent = day(o.approved_at ?? o.created_at);
  const text = `Hello ${supplier.name},\n\nOn ${sent} we sent you this order:\n${orderLines(o.items)}\n\nWe have not had a confirmation yet. Could you please confirm that you have it, and tell us when we can expect delivery?\n\nThank you.`;
  const r = await draftSupplierMessage(a, { clientId: o.client_id, supplierIds: [supplier.id], kind: 'supplier_chase', quoteId: o.quote_id, orderId: o.id, text });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'chase.supplier_prepared', entity: `supplier_order:${o.id}`, source: `quote:${o.quote_id}`, after: { approval: r.approvalId } });
  await post(a, threadId, 'agent', `${supplier.name} has not answered the order for ${client.name}. Here is a reminder to them, not done yet:\n\n${text}\n\n"Do it" approves this text. ${await sendNote(a, supplier.name)}`, r.approvalId);
  return r;
}

// A note asking to renew something that is about to end (a contract, a licence, an agreement) with a client it is with. Memory says when it ends; this only words the ask.
export async function prepareRenewal(a: Actor, threadId: string, o: { itemId: string; field: string; ends: string }): Promise<{ approvalId: string }> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const text = `Dear ${client.name},\n\nOur arrangement "${o.field}" ends on ${o.ends}. If you would like to continue it, please tell us and we will take care of the renewal. If anything should change, let us know.\n\nThank you.`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'renewal', quoteId: '', text });
  await appendAudit(a.dal, { actor: 'agent:admin', action: 'admin.renewal_prepared', entity: `memory_item:${o.itemId}`, source: `counterparty:${th.client_id}`, after: { ends: o.ends, approval: r.approvalId } });
  await post(a, threadId, 'agent', `"${o.field}" with ${client.name} ends on ${o.ends}. Here is a note asking to renew it, not done yet:\n\n${text}\n\n"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
  return r;
}

// A payment seen in the payment service that equals this client's quote (Session 28): a card in their chat, "Do it" marks it received in the approver's name. A pointer, not proof it is theirs.
const PAID_STEP = 'payment_received';
export async function preparePaymentReceived(a: Actor, threadId: string, o: { moneyRecordId: string; amount: number; currency: string; source: string; on: string }): Promise<string> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id), amt = `${money(o.amount)} ${o.currency}`;
  const approvalId = await createApproval(a.dal, {
    step: PAID_STEP, createdBy: 'agent:accounting', modelVersion: 'none', promptVersion: 'payment-match-v1',
    proposal: { change: `Mark ${amt} as received from ${client.name}?`, before: null, after: { amount: o.amount, currency: o.currency }, source: { type: 'client', ref: `counterparty:${th.client_id}`, link: `/chat/t/${threadId}` },
      confidence: { score: 'pending', reason: `A payment of exactly ${amt} reached your payment account on ${o.on} (${o.source}), and ${client.name}'s quote is the only one with that total. The platform cannot see who paid: you decide.` }, suggested_action: 'approve' },
    data: { threadId, amount: o.amount, currency: o.currency, seen: o.source },
  });
  await post(a, threadId, 'agent', `A payment of ${amt} reached your payment account on ${o.on} (${o.source}), the same as ${client.name}'s quote. Is it theirs? Not done yet: "Do it" marks it received${(await needCheck(a)) ? ' (an admin then confirms it)' : ` and moves ${client.name} to Paid`}.`, approvalId);
  return approvalId;
}
onApproved(PAID_STEP, async (a, ap) => {
  const d = (ap.payload ?? {}) as { threadId?: string; amount?: number; currency?: string; seen?: string };
  if (d.threadId && d.amount) await markPayment(a, d.threadId, { received: true, amount: d.amount, currency: d.currency, seen: d.seen });
});

// A meeting that has ended (Session 28): a short thank-you with fixed wording, for one tap. It promises nothing, because the minutes are not known here.
export async function prepareMeetingFollowup(a: Actor, threadId: string, o: { itemId: string; title: string }): Promise<{ approvalId: string }> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const text = `Dear ${client.name},\n\nThank you for taking the time to meet with us. If anything we discussed should be changed or added, please tell us.\n\nKind regards`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'meeting', quoteId: '', text, note: 'It only thanks them; add what was agreed before you approve it.' });
  await appendAudit(a.dal, { actor: 'agent:secretary', action: 'meeting.followup_offered', entity: `memory_item:${o.itemId}`, source: `counterparty:${th.client_id}`, after: { approval: r.approvalId } });
  await post(a, threadId, 'agent', `"${o.title}" with ${client.name} has ended. Here is a short thank-you, not done yet:\n\n${text}\n\n"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
  return r;
}

// A reply to an email from the client (Phase 2): written by the Sales helper from what the business has on record and this session's notes,
// shown as a draft with one button. The model only writes text; it sends nothing.
export async function prepareReply(a: Actor, threadId: string, mail: string, w: Writer): Promise<void> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const { text, issues, calls } = await writeClientReply(a, w, client.name, mail, threadId);
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'reply', quoteId: '', text, note: checkLine(issues) || undefined, unchecked: issues.length });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'client.reply_drafted', entity: `counterparty:${th.client_id}`, after: { approval: r.approvalId, calls, unchecked: issues.length } });
  await post(a, threadId, 'agent', `${client.name} wrote in. Here is a reply, not done yet:

${text}

${issues.length ? `${checkLine(issues)}

` : ''}"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
}

// A small job from the chat: "add a job to book the truck". No preview: it only adds a line to the list, which anyone can tick off.
export async function jobFromChat(a: Actor, threadId: string, text: string): Promise<void> {
  const title = text.replace(/^\s*(ok[, ]+)?(please[, ]+)?(add|create|make|note)( a| the)?( small| new)? (job|task|to-?do)( to| for| to do)?[:,\s]*/i, '').trim() || text.trim();
  await addJob(a, threadId, title);
  await post(a, threadId, 'agent', `Added the job: ${title.slice(0, 120)}. You will find it under Small jobs.`);
}

// --- Sending (founder, 9 Nov 2026) ----------------------------------------------------------------------------------------------
// "Do it" is still the approval. When an admin has switched sending on, a mail server is set and the client has an address on record, the
// approved text is also emailed to the client, from the business's mail server. Every other case says plainly that nothing was sent.
type Outbox = { send(m: { to: string; subject: string; text: string; replyTo?: string }): Promise<void> };
export const sendingOn = (a: Actor) => isEnabled(a.dal, 'third_party_send');
export async function setSending(a: Actor, on: boolean): Promise<void> { await requireAdmin(a); await setFlag(a.dal, 'third_party_send', on, a.profileId); }
const sendNote = async (a: Actor, who = 'the client') => (await sendingOn(a)) ? `Sending is on: "Do it" also emails it to ${who}, if they have an address on record.` : 'Sending is off, so you send it yourself.';

async function deliver(a: Actor, client: { id: string; name: string }, kind: string, approvalId: string, subject: string, body: string, sender?: Outbox): Promise<{ sent: boolean; line: string }> {
  if (!(await sendingOn(a))) return { sent: false, line: `Sending is off, so nothing was sent to ${client.name}: send it yourself.` };
  const to = (await a.dal.find<{ email: string | null }>('counterparties', { id: client.id }))[0]?.email;
  if (!to) return { sent: false, line: `${client.name} has no email address on record, so nothing was sent. Add one on the client details page, or send it yourself.` };
  const out = sender ?? await mailboxOutbox(a.dal).catch(() => null); // a mail server set by the host wins; otherwise the business's own connected mailbox
  if (!out) return { sent: false, line: `No mailbox is connected to send from, so nothing was sent to ${client.name}: connect one in Settings, or send it yourself.` };
  try {
    // Replies go to the connected business mailbox, where the team reads them (founder, 10 Nov 2026).
    const replyTo = (await listMailboxes(a.dal)).find((m) => m.status === 'connected')?.username;
    await out.send({ to, subject, text: body, ...(replyTo && { replyTo }) });
    await appendAudit(a.dal, { actor: a.profileId, action: 'client.message_sent', entity: `counterparty:${client.id}`, after: { kind, approval: approvalId, to_domain: to.split('@')[1] ?? '' } });
    return { sent: true, line: `Sent to ${to}.` };
  } catch (e) {
    await appendAudit(a.dal, { actor: a.profileId, action: 'client.message_send_failed', entity: `counterparty:${client.id}`, after: { kind, approval: approvalId, error: String(e instanceof Error ? e.message : e).slice(0, 200) } });
    return { sent: false, line: `Sending to ${to} failed, so nothing was sent. Try again, or send it yourself.` };
  }
}

// The text of a message that is waiting, for the "change it first" box. A quote has no text to change here.
export async function draftText(a: Actor, threadId: string, approvalId: string): Promise<string | null> {
  const p = await pending(a, threadId, approvalId).catch(() => undefined);
  return p && p.kind !== 'quote' && p.text ? p.text : null;
}

// "Do it", or "do it with my changes" for a message: the person's version is what is approved and sent, the original is kept, and the difference is
// what the helpers later learn from (agents/lessons.ts).
export async function doIt(a: Actor, threadId: string, approvalId: string, sender?: Outbox, changed?: { text: string; reason?: string }): Promise<void> {
  const p = await pending(a, threadId, approvalId);
  const { kind, quoteId, client } = p;
  let text = p.text;
  const mine = changed?.text.replace(/\r\n/g, '\n').trim();
  if (mine && kind !== 'quote' && mine !== text.trim()) { await edit(a, approvalId, { text: mine }, changed?.reason?.trim().slice(0, 300) || undefined); text = mine; }
  else await approve(a, approvalId);
  if (kind === 'supplier_order' || kind === 'rfq' || kind === 'supplier_chase') return finishSupplierMessage(a, threadId, p, approvalId, text, sender);
  const stages = await stageList(a);
  const toStage = kind === 'quote' ? 'Quoted' : kind === 'confirmation' ? 'Confirmed' : null;
  let body = text, subject = kind === 'confirmation' ? 'Your order confirmation' : kind === 'update' ? 'An update on your order' : kind === 'payment_request' ? 'Invoice for your order' : kind === 'followup' ? 'Following up on your quote' : kind === 'reply' ? 'Re: your message' : kind === 'meeting' ? 'Following up on our meeting' : kind === 'checkin' ? 'Checking in' : kind === 'renewal' ? 'Renewing our arrangement' : 'A reminder about your payment';
  if (kind === 'quote') {
    await releaseQuote(a, quoteId);
    const [q] = await a.dal.find<Parameters<typeof describe>[0]>('quotes', { id: quoteId });
    body = `Dear ${client.name},\n\nHere is our quote:\n${describe(q)}\nTotal: ${totalOf(q)}.\n\nPlease tell us if you would like to go ahead.`; // no cost, no margin
    subject = 'Your quote';
  }
  // A person may move a client either way, so a new quote brings a client back from Waiting or Confirmed. A finished client stays where it is.
  const finished = client.stage === 'Paid' || client.stage === stages[stages.length - 1] || client.stage === LOST;
  let moved = '';
  if (toStage && stages.includes(toStage) && !finished && client.stage !== toStage) {
    // The move rests on what the platform recorded: the approved quote, or the approved confirmation.
    await moveClient(a, client.id, toStage, kind === 'quote' ? { kind: 'quote', ref: quoteId } : { kind: 'approval', ref: approvalId }); moved = ` ${client.name} is now at ${toStage}.`; }
  const out = await deliver(a, client, kind, approvalId, subject, body, sender);
  // Approving below the margin threshold is allowed (founder, 13 Nov 2026) but never silent, whether it was the button or a yes in the chat.
  const m = kind === 'quote' ? (await a.dal.find<{ after: { margin?: { status?: string; margin: number | null; threshold: number | null } } | null }>('audit_log', { action: 'quote.drafted', entity: `quote:${quoteId}` }))[0]?.after?.margin : undefined;
  const warn = m?.status === 'below' && m.margin !== null && m.threshold !== null ? ` Warning: this quote is BELOW your margin threshold (${(m.margin * 100).toFixed(1)}% over cost against ${(m.threshold * 100).toFixed(1)}%), and it was approved anyway.` : '';
  await post(a, threadId, 'agent', `Done. ${kind === 'quote' ? 'The quote is approved.' : 'Approved.'}${warn}${moved} ${out.line}${out.sent ? '' : `\n\nHere is the text to send yourself:\n\n${body}`}${kind === 'quote' ? `\n\n[Open the quote to print or save as a PDF](/quote/${quoteId})` : ''}`);
}
export async function notThis(a: Actor, threadId: string, approvalId: string, reason?: string): Promise<void> {
  await pending(a, threadId, approvalId);
  await reject(a, approvalId, reason?.trim().slice(0, 300) || undefined);
  await post(a, threadId, 'agent', 'Left it. Nothing was changed.');
}

// Whether a message waiting for "Do it" still waits, for the buttons on the page.
export async function waitingApprovals(a: Actor, threadId: string): Promise<Set<string>> {
  await sessionThread(a, threadId);
  const ids = (await a.dal.find<{ approval_id: string | null; thread_id: string | null }>('chat_messages', { thread_id: threadId })).filter((m) => m.approval_id).map((m) => m.approval_id!);
  const open = new Set<string>();
  for (const id of ids) { const ap = await getApproval(a.dal, id).catch(() => undefined); if (ap && (ap.status === 'pending' || ap.status === 'escalated')) open.add(id); }
  return open;
}

// --- Payments, marked by hand --------------------------------------------------------------------------------------------------
// No payment service is connected (founder, 8 Nov 2026), so the team says whether a payment came. The platform records who said it and
// never claims money arrived on its own. An admin may switch on a check: then a marked payment waits for an admin to confirm it before the
// client moves to Paid.
export interface PaymentRow { id: string; amount: string | number | null; currency: string | null; note: string | null; status: 'received' | 'awaiting_check' | 'confirmed' | 'not_received'; marked_by: string }
const needCheck = async (a: Actor) => (((await getOrganisation(a))?.settings ?? {}) as { payments_need_check?: boolean }).payments_need_check === true;
export const paymentsNeedCheck = needCheck;
export async function setPaymentsNeedCheck(a: Actor, on: boolean): Promise<void> {
  await requireAdmin(a);
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, payments_need_check: on } });
}
const nameOf = async (a: Actor, id: string) => (await a.dal.find<{ id: string; name: string }>('profiles', { id }))[0]?.name ?? 'Someone';

async function moveToPaid(a: Actor, clientId: string): Promise<string> {
  const stages = await stageList(a);
  const c = await getClient(a, clientId);
  if (!stages.includes('Paid') || c.stage === 'Paid' || c.stage === stages[stages.length - 1] || c.stage === LOST) return ''; // a payment can come at any point
  await moveClient(a, clientId, 'Paid'); // the team's word, so a person's move
  return ` ${c.name} is now at Paid.`;
}

export async function markPayment(a: Actor, threadId: string, o: { received: boolean; amount?: number; currency?: string; note?: string; seen?: string; via?: string; exact?: boolean }): Promise<void> {
  const th = await sessionThread(a, threadId);
  const amount = o.amount !== undefined && Number.isFinite(o.amount) && o.amount > 0 ? o.amount : null;
  const status = !o.received ? 'not_received' as const : (await needCheck(a)) ? 'awaiting_check' as const : 'received' as const;
  const id = randomUUID();
  await a.dal.insert('client_payments', { id, counterparty_id: th.client_id, amount, currency: o.currency?.trim().toUpperCase().slice(0, 3) || null, note: o.note?.trim().slice(0, 300) || null, status, marked_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'payment.marked', entity: `counterparty:${th.client_id}`, after: { payment: id, status, amount } });
  const who = o.via ?? await nameOf(a, a.profileId);
  const how = amount === null ? '' : ` of ${money(amount)}${o.currency ? ` ${o.currency.trim().toUpperCase().slice(0, 3)}` : ''}`;
  const tail = status === 'not_received' ? ' Nothing was changed.' : status === 'awaiting_check' ? ' It waits for an admin to confirm before the client moves to Paid.' : await moveToPaid(a, th.client_id);
  await post(a, threadId, 'agent', status === 'not_received' ? `${who} marked that payment${how} has not come yet.${tail}` : `${who} marked payment${how} as received. ${o.via && o.seen && o.exact ? `The payment service shows a payment of exactly that amount (${o.seen}), and no other unpaid client has a quote for it. It carried no reference, so it is matched by amount alone.` : o.via && o.seen ? `The payment service shows it (${o.seen}), with the reference the invoice asked the client to quote.` : o.seen ? `The payment service shows a payment of that amount (${o.seen}); that it is this client's is ${who}'s word.` : "This is the team's word: no payment service is connected, so the platform did not see it."}${tail}`);
}

// An admin confirms or does not confirm a payment that waits for a check.
export async function checkPayment(a: Actor, threadId: string, paymentId: string, ok: boolean): Promise<void> {
  await requireAdmin(a);
  const th = await sessionThread(a, threadId);
  const n = await a.dal.update('client_payments', { status: ok ? 'confirmed' : 'not_received', checked_by: a.profileId, checked_at: new Date().toISOString() }, { id: paymentId, counterparty_id: th.client_id, status: 'awaiting_check' });
  if (!n) fail('That payment is not waiting for a check.');
  await appendAudit(a.dal, { actor: a.profileId, action: ok ? 'payment.confirmed' : 'payment.not_confirmed', entity: `counterparty:${th.client_id}`, after: { payment: paymentId } });
  const tail = ok ? await moveToPaid(a, th.client_id) : '';
  await post(a, threadId, 'agent', ok ? `${await nameOf(a, a.profileId)} confirmed the payment.${tail}` : `${await nameOf(a, a.profileId)} did not confirm the payment, so the client stays where they are.`);
}

export async function listPayments(a: Actor, threadId: string): Promise<PaymentRow[]> {
  const th = await sessionThread(a, threadId);
  return (await a.dal.find<PaymentRow & { counterparty_id: string; marked_at: string }>('client_payments', { counterparty_id: th.client_id })).sort((x, y) => +new Date(x.marked_at) - +new Date(y.marked_at)).slice(-5);
}

// A job started by a helper from this chat posts its result back here, as what the platform recorded (sources it really read), or why it stopped.
export async function postTaskResult(a: Actor, threadId: string, agent: string, text: string): Promise<void> {
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: text, agent, thread_id: threadId });
}

// --- Quote several clients at once (founder, 9 Nov 2026) ---------------------------------------------------------------------------
// "Quote everyone who has not been quoted yet, 500 of widget-a at 12%": each client at the first stage that this person may see gets its own
// preview in its own chat, by the same rules as one quote (a price on record for every line, otherwise skipped with the reason). Nothing is
// approved until a person presses the button: one for all of them here, or "Do it" in a client's own chat.
const MAX_BULK = 50;
const lastIn = async (a: Actor, threadId: string) => (await a.dal.find<{ seq: number | string; content: string; approval_id: string | null; thread_id: string | null; label?: string | null }>('chat_messages', { thread_id: threadId })).filter((m) => m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);

export async function prepareBulkQuote(a: Actor, parse: QuoteParser, originId: string, text: string, now = new Date()): Promise<void> {
  const first = (await stageList(a))[0];
  const seen = await visibleClientIds(a);
  const all = (await a.dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' })).filter((c) => seen.has(c.id) && (c.stage ?? first) === first).sort((x, y) => x.name.localeCompare(y.name));
  const chosen = all.slice(0, MAX_BULK);
  if (!chosen.length) return void await post(a, originId, 'agent', `Nobody you can see is at ${first}, so there is nobody to quote.`);
  const threads = await a.dal.find<{ id: string; client_id: string | null }>('chat_threads');
  const ready: { name: string; approval: string }[] = [], skipped: string[] = [];
  for (const c of chosen) {
    const th = threads.find((x) => x.client_id === c.id);
    if (!th) { skipped.push(`${c.name}: no chat`); continue; }
    try {
      await prepareQuote(a, parse, th.id, text, now);
      const m = await lastIn(a, th.id);
      if (m?.approval_id) ready.push({ name: c.name, approval: m.approval_id }); else skipped.push(`${c.name}: ${(m?.content ?? '').slice(0, 200)}`);
    } catch (e) { skipped.push(`${c.name}: ${e instanceof Error ? e.message : 'could not be prepared'}`); }
  }
  const head = ready.length ? `I prepared ${ready.length} quote${ready.length === 1 ? '' : 's'}, each in its own client's chat, not done yet (clients at ${first}):\n${ready.map((r) => `- ${r.name}`).join('\n')}` : `I did not prepare any quote (clients at ${first}).`;
  const tail = (skipped.length ? `\n\nSkipped:\n${skipped.map((x) => `- ${x}`).join('\n')}` : '') + (all.length > MAX_BULK ? `\n\nOnly the first ${MAX_BULK} were tried; ask again for the rest.` : '');
  await post(a, originId, 'agent', ready.length ? `${head}${tail}\n\n"Do it for all" approves every one of them. ${await sendNote(a)}` : `${head}${tail}`, ready[0]?.approval);
  if (ready.length) await appendAudit(a.dal, { actor: a.profileId, action: 'quote.bulk_prepared', entity: `chat_thread:${originId}`, after: { anchor: ready[0].approval, approvals: ready.map((r) => r.approval) } });
}

async function bulkOf(a: Actor, originId: string, anchor: string) {
  return (await a.dal.find<{ action: string; entity: string; after: { anchor?: string; approvals?: string[] } | null }>('audit_log')).find((e) => e.action === 'quote.bulk_prepared' && e.entity === `chat_thread:${originId}` && e.after?.anchor === anchor)?.after?.approvals ?? null;
}
// Which "Do it for all" buttons still have something to do, in a chat that is not a client's.
export async function bulkWaiting(a: Actor, originId: string): Promise<Set<string>> {
  const open = new Set<string>();
  for (const m of (await a.dal.find<{ approval_id: string | null; thread_id: string | null }>('chat_messages', { thread_id: originId })).filter((x) => x.approval_id)) {
    for (const id of (await bulkOf(a, originId, m.approval_id!)) ?? []) { const ap = await getApproval(a.dal, id).catch(() => undefined); if (ap && (ap.status === 'pending' || ap.status === 'escalated')) { open.add(m.approval_id!); break; } }
  }
  return open;
}
export async function doAll(a: Actor, originId: string, anchor: string, sender?: Outbox): Promise<void> {
  const th = (await a.dal.find<{ id: string; client_id: string | null }>('chat_threads', { id: originId }))[0];
  const ids = th && !th.client_id ? await bulkOf(a, originId, anchor) : null;
  if (!ids) return fail('Those quotes are not waiting here.');
  const msgs = await a.dal.find<{ approval_id: string | null; thread_id: string | null }>('chat_messages');
  let done = 0, left = 0;
  for (const id of ids) {
    const tid = msgs.find((m) => m.approval_id === id && m.thread_id !== originId)?.thread_id;
    try { if (!tid) throw new Error('missing'); await doIt(a, tid, id, sender); done++; } catch { left++; }
  }
  await post(a, originId, 'agent', `Approved ${done} quote${done === 1 ? '' : 's'}.${left ? ` ${left} could not be done: already dealt with, or not yours to decide.` : ''}`);
}


// --- The supplier side (founder, 13 Nov 2026) ---------------------------------------------------------------------------------------------
// A middleman buys to fill what a client orders. Once a client's order is confirmed, one order per supplier is proposed from the approved quote, in the client's
// chat, with the usual card and one button. A person can also ask suppliers for a price ("ask the suppliers for 500 WIDGET-A") and compare what they charge.
// Fixed wording, no model writes any of it, and nothing goes to a supplier without "Do it".
export interface SupplierOrderRow { id: string; client_id: string; quote_id: string; supplier_id: string; items: { item: string; quantity: number; cost: number; currency: string; unit: string | null }[]; total: string | number; currency: string; status: 'proposed' | 'approved' | 'sent' | 'paid' | 'cancelled'; approval_id: string | null; created_at: Date | string; approved_at: Date | string | null }

const orderLines = (items: SupplierOrderRow['items']) => items.map((l) => `- ${l.quantity} × ${l.item} at ${money(l.cost)} ${l.currency}${l.unit ? ` per ${l.unit}` : ''}`).join('\n');

// Session 27: an order unlike the business's history is said so on its card. Needs 3 earlier orders to have a history at all.
// ponytail: two crude tests (a supplier never ordered from, an amount over 3 times the biggest so far); model-free, flag only, nothing is blocked.
export async function unusualOrder(dal: TenantDal, supplierId: string, total: number, currency: string): Promise<string | null> {
  const past = (await dal.find<{ supplier_id: string; total: number | string; currency: string; status: string }>('supplier_orders')).filter((o) => o.status !== 'cancelled' && o.status !== 'proposed');
  if (past.length < 3) return null;
  if (!past.some((o) => o.supplier_id === supplierId)) return 'this supplier has not been ordered from before';
  const big = Math.max(0, ...past.filter((o) => o.currency === currency).map((o) => Number(o.total)));
  return big && total > 3 * big ? `it is more than 3 times your biggest order so far (${big} ${currency})` : null;
}

// One order per supplier from the client's latest approved quote, for suppliers that have none yet for that quote. Returns how many were proposed.
export async function proposeSupplierOrders(a: Actor, threadId: string, quiet = false): Promise<number> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const quotes = (await a.dal.find<{ id: string; client_id: string; status: string; items: { item: string; price_id: string; cost: number; quantity: number; currency: string; unit: string | null }[] }>('quotes')).filter((q) => q.client_id === th.client_id && q.status === 'approved');
  const order = (await a.dal.find<{ action: string; entity: string }>('audit_log')).filter((e) => e.action === 'quote.approved').map((e) => e.entity.slice(6));
  const q = [...quotes].sort((x, y) => order.indexOf(y.id) - order.indexOf(x.id))[0];
  if (!q) { if (!quiet) await post(a, threadId, 'agent', `There is no approved quote for ${client.name} yet, so there is nothing to order from suppliers.`); return 0; }
  const prices = new Map((await a.dal.find<{ id: string; counterparty_id: string }>('prices')).map((p) => [p.id, p.counterparty_id]));
  const suppliers = new Map((await a.dal.find<{ id: string; name: string; type: string }>('counterparties', { type: 'supplier' })).map((s) => [s.id, s.name]));
  const have = new Set((await a.dal.find<{ quote_id: string; supplier_id: string; status: string }>('supplier_orders')).filter((o) => o.quote_id === q.id && o.status !== 'cancelled').map((o) => o.supplier_id));
  const by = new Map<string, typeof q.items>();
  for (const l of q.items) { const s = prices.get(l.price_id); if (s && suppliers.has(s) && !have.has(s)) by.set(s, [...(by.get(s) ?? []), l]); }
  let n = 0;
  for (const [supplierId, lines] of by) {
    const currencies = new Set(lines.map((l) => l.currency));
    const total = lines.reduce((s, l) => s + l.cost * l.quantity, 0);
    const items = lines.map((l) => ({ item: l.item, quantity: l.quantity, cost: l.cost, currency: l.currency, unit: l.unit }));
    const name = suppliers.get(supplierId)!;
    const cur = [...currencies][0];
    const text = `Dear ${name},\n\nWe would like to place this order:\n${orderLines(items)}\nTotal: ${money(total)} ${cur}${currencies.size > 1 ? ' (lines in more than one currency: see each line)' : ''}.\n\nPlease confirm that you can supply it, the delivery date, and how you would like to be paid.`;
    const orderId = randomUUID();
    const r = await draftSupplierMessage(a, { clientId: th.client_id, supplierIds: [supplierId], kind: 'supplier_order', quoteId: q.id, orderId, text });
    await a.dal.insert('supplier_orders', { id: orderId, client_id: th.client_id, quote_id: q.id, supplier_id: supplierId, items, total, currency: cur, approval_id: r.approvalId });
    await appendAudit(a.dal, { actor: 'agent:sales', action: 'supplier_order.proposed', entity: `counterparty:${th.client_id}`, source: `quote:${q.id}`, after: { order: orderId, supplier: supplierId, approval: r.approvalId } });
    const odd = await unusualOrder(a.dal, supplierId, total, cur);
    if (odd) await appendAudit(a.dal, { actor: 'system:safety', action: 'safety.unusual_order', entity: `supplier_order:${orderId}`, after: { reason: odd } });
    await post(a, threadId, 'agent', `Here is the order to ${name} for ${client.name}'s order, not done yet:\n\n${text}${odd ? `\n\nLook twice: ${odd}.` : ''}\n\n"Do it" approves this text. ${await sendNote(a, 'the supplier')}`, r.approvalId);
    n++;
  }
  return n;
}

// Ask the suppliers for a price on something a client wants. ONE card for all of them: the same fixed words go to each, and "Do it" sends them one by one.
// Suppliers that have supplied the item before come first; with none, every supplier with an address (at most six) so a person can see who would be asked.
export type RfqReader = (text: string) => Promise<{ item?: string; quantity?: number } | null>;
export async function prepareRfq(a: Actor, read: RfqReader, threadId: string, text: string): Promise<void> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const got = await read(text).catch(() => null);
  const item = got?.item?.trim();
  // The item must be something the person actually said: a model's reading of the request is never taken on its own word.
  if (!item || !text.toLowerCase().includes(item.toLowerCase())) return void await post(a, threadId, 'agent', 'I could not tell what to ask the suppliers for. Say the item and, if you know it, how many, for example "ask the suppliers for 500 WIDGET-A".', undefined, 'question');
  const quantity = got?.quantity !== undefined && Number.isFinite(got.quantity) && got.quantity > 0 ? got.quantity : undefined;
  const suppliers = (await a.dal.find<{ id: string; name: string; email: string | null }>('counterparties', { type: 'supplier' })).filter((s) => s.email);
  const priced = new Set((await a.dal.find<{ counterparty_id: string; item: string }>('prices')).filter((p) => p.item.toLowerCase() === item.toLowerCase()).map((p) => p.counterparty_id));
  const chosen = [...suppliers.filter((s) => priced.has(s.id)), ...suppliers.filter((s) => !priced.has(s.id))].slice(0, 6);
  if (!chosen.length) return void await post(a, threadId, 'agent', 'No supplier has an email address on record, so there is nobody to ask. Add a supplier with an address first.');
  const body = `Hello,\n\nCould you please give us your best price and delivery time for ${quantity ? `${quantity} × ` : ''}${item}? Please also tell us how long the price is valid and what your payment terms are.\n\nThank you.`;
  const r = await draftSupplierMessage(a, { clientId: th.client_id, supplierIds: chosen.map((s) => s.id), kind: 'rfq', quoteId: '', text: body });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'rfq.prepared', entity: `counterparty:${th.client_id}`, after: { item, quantity: quantity ?? null, suppliers: chosen.length, approval: r.approvalId } });
  await post(a, threadId, 'agent', `Here is a request for a price on ${item}, for ${client.name}, not done yet. It would go to ${chosen.map((s) => s.name).join(', ')}:\n\n${body}\n\n"Do it" approves this text. ${await sendNote(a, 'each supplier')}`, r.approvalId);
}

// What the suppliers charge for an item right now, from the price book: valid today, cheapest first, one currency at a time (no exchange rate is guessed).
export async function compareSuppliers(a: Actor, read: RfqReader, threadId: string, text: string, now = new Date()): Promise<void> {
  const th = await sessionThread(a, threadId);
  const got = await read(text).catch(() => null);
  const item = got?.item?.trim();
  if (!item || !text.toLowerCase().includes(item.toLowerCase())) return void await post(a, threadId, 'agent', 'I could not tell which item to compare. Say the item, for example "compare the suppliers for WIDGET-A".', undefined, 'question');
  const today = now.toISOString().slice(0, 10);
  const names = new Map((await a.dal.find<{ id: string; name: string }>('counterparties', { type: 'supplier' })).map((s) => [s.id, s.name]));
  const rows = (await a.dal.find<{ counterparty_id: string; item: string; value: string | number; currency: string; unit: string | null; valid_from: Date | string | null; valid_to: Date | string | null }>('prices'))
    .filter((p) => names.has(p.counterparty_id) && p.item.toLowerCase() === item.toLowerCase() && (!p.valid_from || day(p.valid_from)! <= today) && (!p.valid_to || day(p.valid_to)! >= today));
  if (!rows.length) return void await post(a, threadId, 'agent', `No supplier has a price for ${item} that is valid today. You can ask them: "ask the suppliers for ${item}". When their replies are approved into the price book, ask me to compare again.`);
  const byCur = new Map<string, typeof rows>();
  for (const r of rows) byCur.set(r.currency, [...(byCur.get(r.currency) ?? []), r]);
  const parts = [...byCur].map(([cur, rs]) => {
    const sorted = [...rs].sort((x, y) => Number(x.value) - Number(y.value));
    const list = sorted.map((r) => `- ${names.get(r.counterparty_id)}: ${money(Number(r.value))} ${cur}${r.unit ? ` per ${r.unit}` : ''}${r.valid_to ? ` until ${day(r.valid_to)}` : ''}`).join('\n');
    return `In ${cur}:\n${list}${sorted.length > 1 ? `\nCheapest: ${names.get(sorted[0].counterparty_id)}.` : ''}`;
  });
  void th;
  await post(a, threadId, 'agent', `${item}, from the price book (prices valid today):\n\n${parts.join('\n\n')}${byCur.size > 1 ? '\n\nThe prices are in different currencies, so they are not compared with each other.' : ''}\n\nThis is what is on record, not a promise: check validity and minimum orders before you quote.`);
}

// "We paid this supplier": the team's word, audited, no payment service is connected. Anyone in the organisation may mark it.
export async function markSupplierPaid(a: Actor, orderId: string): Promise<void> {
  const [o] = await a.dal.find<SupplierOrderRow>('supplier_orders', { id: orderId });
  if (!o) return fail('That order does not exist.');
  if (o.status !== 'approved' && o.status !== 'sent') return fail('Only an approved order can be marked as paid.');
  await a.dal.update('supplier_orders', { status: 'paid', paid_at: new Date().toISOString(), paid_by: a.profileId }, { id: orderId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'supplier_order.paid', entity: `supplier_order:${orderId}`, source: `quote:${o.quote_id}`, after: { supplier: o.supplier_id, total: Number(o.total), currency: o.currency } });
}

// "Do it" on an order to a supplier or a request for a price: approved, then sent to each supplier if sending is on and they have an address.
async function finishSupplierMessage(a: Actor, threadId: string, p: Awaited<ReturnType<typeof pending>>, approvalId: string, text: string, sender?: Outbox): Promise<void> {
  const suppliers = (await a.dal.find<{ id: string; name: string }>('counterparties', { type: 'supplier' })).filter((s) => p.supplierIds.includes(s.id));
  const subject = p.kind === 'rfq' ? 'Request for a price' : p.kind === 'supplier_chase' ? 'Following up on our order' : 'Our order';
  const lines: string[] = []; let sentAny = false;
  for (const s of suppliers) { const out = await deliver(a, s, p.kind, approvalId, subject, text, sender); lines.push(`${s.name}: ${out.line}`); sentAny ||= out.sent; }
  if (p.kind === 'supplier_chase') { // a reminder changes nothing about the order itself: it stays as it was
    await appendAudit(a.dal, { actor: a.profileId, action: 'supplier_order.chase_approved', entity: `supplier_order:${p.orderId}`, after: { sent: sentAny, approval: approvalId } });
  } else if (p.orderId) {
    await a.dal.update('supplier_orders', { status: sentAny ? 'sent' : 'approved', approved_at: new Date().toISOString() }, { id: p.orderId });
    await appendAudit(a.dal, { actor: a.profileId, action: 'supplier_order.approved', entity: `supplier_order:${p.orderId}`, source: `quote:${p.quoteId}`, after: { sent: sentAny, approval: approvalId } });
  } else await appendAudit(a.dal, { actor: a.profileId, action: 'rfq.approved', entity: `counterparty:${p.client.id}`, after: { suppliers: suppliers.length, sent: sentAny, approval: approvalId } });
  await post(a, threadId, 'agent', `Done. Approved.\n${lines.join('\n')}${sentAny ? '' : `\n\nHere is the text to send yourself:\n\n${text}`}`);
}

// The payment request that follows a delivery: fixed wording from the approved quote, one card, one button. (The reminder after it is `prepareMessage`.)
export async function preparePaymentRequest(a: Actor, threadId: string): Promise<boolean> {
  const th = await sessionThread(a, threadId);
  const client = await getClient(a, th.client_id);
  const quotes = (await a.dal.find<{ id: string; client_id: string; status: string; items: Parameters<typeof describe>[0]['items'] }>('quotes')).filter((q) => q.client_id === th.client_id && q.status === 'approved');
  const order = (await a.dal.find<{ action: string; entity: string }>('audit_log')).filter((e) => e.action === 'quote.approved').map((e) => e.entity.slice(6));
  const q = [...quotes].sort((x, y) => order.indexOf(y.id) - order.indexOf(x.id))[0];
  if (!q) return false;
  const text = `Dear ${client.name},

Invoice {code}
When you pay, please put the reference {code} in the payment so we can match it.
Your order has been delivered. Amount due: ${totalOf(q)}
${describe(q)}

Please tell us the date you pay so we can update our records, and tell us if anything about the delivery is not right.`;
  const r = await draftClientMessage(a, { clientId: th.client_id, kind: 'payment_request', quoteId: q.id, text });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'chain.payment_request_prepared', entity: `counterparty:${th.client_id}`, source: `quote:${q.id}`, after: { approval: r.approvalId } });
  await post(a, threadId, 'agent', `${client.name}'s order has been delivered. Here is the invoice, not done yet:

${r.text}

"Do it" approves this text. ${await sendNote(a)}`, r.approvalId);
  return true;
}

// What every helper is told about sending, read live (agents/brief.ts cannot know about the switch itself).
registerPlatformFacts(async (a, threadId) => {
  const th = threadId ? (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId }))[0] : undefined;
  const client = th?.client_id ? (await a.dal.find<{ name: string; email: string | null }>('counterparties', { id: th.client_id }))[0] : undefined;
  return { sending: await sendingOn(a), ...(client && { client }) };
});

// A price someone asked a supplier for has come in (its card was approved into the price book): the client's chat is told, with one tap to quote it. This only follows up on
// requests a person made in a chat (rfq.prepared); it looks at nothing else and is not a price watcher. It tells once per request, and never quotes by itself.
onPricesAdded(async (a, rows) => {
  const asked = await a.dal.find<{ entity: string; after: { item?: string; quantity?: number | null; approval?: string } | null }>('audit_log', { action: 'rfq.prepared' });
  const told = new Set((await a.dal.find<{ after: { approval?: string } | null }>('audit_log', { action: 'rfq.price_arrived' })).map((e) => e.after?.approval));
  const threads = await a.dal.find<{ id: string; client_id: string | null }>('chat_threads');
  for (const r of asked) {
    const q = r.after;
    if (!q?.item || !q.approval || told.has(q.approval)) continue;
    const ap = await getApproval(a.dal, q.approval).catch(() => undefined);
    if (ap?.status !== 'approved') continue; // only for a request that was really made
    const want = q.item.toLowerCase();
    const hit = rows.find((p) => { const have = p.item.toLowerCase(); return have === want || have.includes(want) || want.includes(have); });
    const clientId = r.entity.slice(r.entity.indexOf(':') + 1), th = threads.find((x) => x.client_id === clientId);
    if (!hit || !th) continue;
    const client = (await a.dal.find<{ name: string }>('counterparties', { id: clientId }))[0]?.name ?? 'the client';
    const qty = q.quantity ?? 1, short = hit.item.length <= 30;
    const taps = short ? (await markupOptions(a, clientId)).map((o) => `Quote ${qty} of ${hit.item}: ${o}`) : [];
    await post(a, th.id, 'agent', `A price for ${hit.item} has come in: ${hit.supplier} charges ${money(hit.value)} ${hit.currency}${hit.unit ? ` per ${hit.unit}` : ''}. You asked for it for ${client}. ${taps.length >= 2 ? 'Tap to quote it:' : `To quote it, say how many and the markup, for example "quote ${qty} of ${hit.item} at 12% over cost".`}${choicesBlock(`Quote ${hit.item} for ${client}?`, taps)}`, undefined, 'question');
    await appendAudit(a.dal, { actor: 'agent:sales', action: 'rfq.price_arrived', entity: `counterparty:${clientId}`, source: `approval:${q.approval}`, after: { approval: q.approval, item: hit.item, supplier: hit.supplier } });
  }
});
