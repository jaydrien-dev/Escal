import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { emit, gate, NONE } from './core.ts';
import { fileOutput, folderFor, KINDS } from './filing.ts';
import { fxRate } from './fx.ts';

// Sales (spec 6): enquiry intake, quote drafts from current prices, margin check. A quote stays a draft
// until a person approves its card; even then it is only marked approved. Nothing is sent from here.

// The margin threshold is the tenant's own, set by an admin (Settings). It is a markup on cost, the same
// measure as the markup on a line: 0.15 means the quote must earn at least 15% over cost. No default is built
// in: unset means a person decides every quote (no guessed thresholds).
export async function setMarginThreshold(a: Actor, share: number | null) {
  if (share !== null && !(Number.isFinite(share) && share >= 0)) throw new AccountError('the margin threshold is a share of the cost price, 0 or more');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, margin_threshold: share } });
}
const threshold = async (a: Actor) => (((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null }).margin_threshold ?? null;

interface PriceRow { id: string; item: string; value: string | number; currency: string; unit: string | null; valid_from: Date | string | null; valid_to: Date | string | null; source_reference: string }
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);

// Prices come from the `prices` table, which changes often and is kept up to date elsewhere (not from memory).
// Records an enquiry as a draft and says which requested items have a price on file.
export async function intakeEnquiry(a: Actor, e: { clientId: string; items: { item: string; quantity?: number }[]; sourceRef: string }) {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: e.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  if (!e.sourceRef.trim() || !e.items.length) throw new AccountError('an enquiry needs a source and at least one item');
  const prices = await a.dal.find<PriceRow>('prices');
  const items = e.items.map((i) => ({ ...i, price_ids: prices.filter((p) => p.item.toLowerCase() === i.item.toLowerCase()).map((p) => p.id) }));
  const out = await emit(a, 'sales', { kind: 'enquiry', v: NONE, content: { client_id: e.clientId, client: client.name, items, source: e.sourceRef } });
  return { enquiryId: out.id, items, missingPrice: items.filter((i) => !i.price_ids.length).map((i) => i.item) };
}

// A one-off line (`adhoc`, founder, 13 Nov 2026) is something with no price on record: a person types its price and, if they want a margin, its cost. It is marked as typed
// by a person wherever it shows, it never pretends to be from the price book, and the quote still waits for "Do it" like any other.
export interface QuoteLine { item: string; priceId?: string; quantity?: number; markup?: number; sell?: number; acceptEnded?: boolean; adhoc?: { cost?: number; currency: string; source: string; by: string } }
export type QuoteResult =
  | { status: 'incomplete'; problems: string[] }
  | { status: 'drafted'; quoteId: string; approvalId: string; margin: number | null; check: MarginCheck; warnings: string[]; code?: string };
export type MarginCheck = { status: 'ok' | 'below' | 'threshold_not_set' | 'not_computed'; margin: number | null; threshold: number | null };

// Builds a quote from the price row of each line (`priceId`). Cost is that price; the quoted price is `sell`, or
// cost x (1 + `markup`). Each line keeps the price id and its source, so the order check can find it later. A line
// with no price, or one not valid yet, stops the quote: nothing is made from a guess. A price that has ended is
// warned about. The quoter may give a threshold for this quote; it wins over the organisation setting. Margin = (sell - cost) / cost over the whole quote, the same measure as the markup.
export async function draftQuote(a: Actor, q: { clientId: string; enquiryId?: string; lines: QuoteLine[]; threshold?: number; currency?: string }, now = new Date()): Promise<QuoteResult> {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: q.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  const problems: string[] = [], warnings: string[] = [], endedUsed: string[] = [];
  const lines: Record<string, unknown>[] = [];
  const currencies = new Set<string>();
  const today = now.toISOString().slice(0, 10);
  for (const l of q.lines) {
    if (l.adhoc) {
      const cost = l.adhoc.cost;
      if (l.sell === undefined || !Number.isFinite(l.sell) || l.sell <= 0) { problems.push(`"${l.item}" needs a price to quote.`); continue; }
      if (cost !== undefined && !(Number.isFinite(cost) && cost >= 0)) { problems.push(`The cost of "${l.item}" is not a number.`); continue; }
      currencies.add(l.adhoc.currency);
      lines.push({ item: l.item, price_id: null, cost: cost ?? null, sell: l.sell, quantity: l.quantity ?? 1, currency: l.adhoc.currency, unit: null, adhoc: true, adhoc_source: l.adhoc.source, adhoc_by: l.adhoc.by });
      warnings.push(`"${l.item}" is a one-off line typed by a person, not from the price book: nothing on record backs ${cost === undefined ? 'its price' : 'its price or cost'}.`);
      continue;
    }
    const [p] = await a.dal.find<PriceRow>('prices', { id: l.priceId! });
    const cost = p ? Number(p.value) : NaN;
    const sell = l.sell ?? (l.markup === undefined ? NaN : cost * (1 + l.markup));
    if (!p || !Number.isFinite(cost)) { problems.push(`No price on file for ${l.item}.`); continue; }
    if (!Number.isFinite(sell) || sell <= 0) { problems.push(`${l.item} needs a quoted price or a markup.`); continue; }
    if (day(p.valid_from) && day(p.valid_from)! > today) { problems.push(`The price for ${l.item} is not valid until ${day(p.valid_from)}.`); continue; }
    if (day(p.valid_to) && day(p.valid_to)! < today) {
      // An old rate feeding a quote is how quotes go wrong, so it stops here unless the quoter says on purpose to use it. Then the card asks for an edit, not a tap.
      if (!l.acceptEnded) { problems.push(`The price for ${l.item} ended on ${day(p.valid_to)}. Update the price, or say you accept the old one.`); continue; }
      warnings.push(`The price for ${l.item} ended on ${day(p.valid_to)}, and the quoter chose to use it.`); endedUsed.push(l.item);
    }
    currencies.add(p.currency);
    lines.push({
      item: l.item, price_id: p.id, cost, sell, quantity: l.quantity ?? 1, currency: p.currency, unit: p.unit,
      valid_from: day(p.valid_from), valid_to: day(p.valid_to), price_source: p.source_reference,
    });
  }
  if (!q.lines.length) problems.push('A quote needs at least one line.');
  if (problems.length) return { status: 'incomplete', problems };

  // One currency for the whole quote (`currency`): each line is converted at the rate an admin set, said on the line and in the preview. Cost and price convert at the same
  // rate, so the margin is the same as before the conversion. No rate set for a pair: the quote stops and says which, nothing is guessed (agents/fx.ts).
  if (q.currency && !problems.length) {
    for (const l of lines) {
      const from = l.currency as string;
      if (from === q.currency) continue;
      const fx = await fxRate(a, from, q.currency);
      if (!fx) { problems.push(`No exchange rate is set for ${from} to ${q.currency}. An admin can set one in Settings.`); continue; }
      l.orig_currency = from; l.orig_sell = l.sell; l.fx_rate = fx.rate; l.fx_as_of = fx.as_of;
      l.sell = (l.sell as number) * fx.rate; if (l.cost !== null) l.cost = (l.cost as number) * fx.rate; l.currency = q.currency;
      warnings.push(`${l.item}: converted from ${from} to ${q.currency} at ${Math.round(fx.rate * 10000) / 10000}${fx.as_of ? `, the rate set on ${fx.as_of}` : ''}.`);
    }
    if (problems.length) return { status: 'incomplete', problems };
    currencies.clear(); currencies.add(q.currency);
  }
  const one = currencies.size === 1;
  if (!one) warnings.push('The lines are not all in one currency, so the margin was not worked out.');
  const unknownCost = lines.some((l) => l.cost === null); // a one-off line with no cost given: the margin is not worked out, never guessed
  if (unknownCost) warnings.push('A one-off line has no cost, so the margin was not worked out.');
  const cost = lines.reduce((s, l) => s + ((l.cost as number | null) ?? 0) * (l.quantity as number), 0);
  const gain = lines.reduce((s, l) => s + ((l.sell as number) - ((l.cost as number | null) ?? 0)) * (l.quantity as number), 0);
  const margin = one && !unknownCost && cost > 0 ? gain / cost : null;
  if (q.threshold !== undefined && !(Number.isFinite(q.threshold) && q.threshold >= 0)) throw new AccountError('the margin threshold is a share of the cost price, 0 or more');
  const t = q.threshold ?? (await threshold(a)); // the quoter may set it for this quote; there is no default
  const check: MarginCheck = margin === null ? { status: 'not_computed', margin, threshold: t }
    : t === null ? { status: 'threshold_not_set', margin, threshold: t }
    : { status: margin < t ? 'below' : 'ok', margin, threshold: t };
  const pct = (x: number | null) => (x === null ? 'unknown' : `${(x * 100).toFixed(1)}%`);
  const by = q.threshold === undefined ? '' : ' (set by the quoter for this quote)';
  const verdict = check.status === 'below' ? `BELOW the margin threshold (${pct(t)} over cost${by}).`
    : check.status === 'ok' ? `Above the margin threshold (${pct(t)} over cost${by}).`
    : check.status === 'threshold_not_set' ? 'No margin threshold is set, so a person must judge it.' : 'Margin could not be worked out.';

  const oneOff = lines.filter((l) => l.adhoc).length;
  const quoteId = randomUUID();
  await a.dal.insert('quotes', { id: quoteId, client_id: q.clientId, items: lines, margin });
  const out = await emit(a, 'sales', {
    id: quoteId, kind: 'quote_draft', outputType: 'quote', v: NONE,
    content: { client_id: q.clientId, enquiry_id: q.enquiryId ?? null, lines, margin: check, warnings },
    card: {
      step: 'quote_review',
      change: `Approve this quote for ${client.name}? Margin ${pct(margin)} over cost: ${verdict}${warnings.length ? ` ${warnings.join(' ')}` : ''}`,
      before: null, after: { lines, margin },
      source: { type: 'quote', ref: `quote:${quoteId}`, link: `/quotes/${quoteId}` },
      confidence: { score: 'pending', reason: `Worked out from ${lines.length - oneOff} price(s) on file${oneOff ? ` and ${oneOff} one-off line(s) typed by a person` : ''}; ${check.status === 'ok' ? 'margin is within the threshold' : verdict}` },
      suggested_action: endedUsed.length || oneOff ? 'edit' : check.status === 'ok' ? 'approve' : check.status === 'below' ? 'reject' : 'edit',
    },
  });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'quote.drafted', entity: `quote:${quoteId}`, after: { margin: check, warnings, adhoc_lines: oneOff, ended_prices_accepted: endedUsed, threshold_set_by_quoter: q.threshold !== undefined }, source: `quote:${quoteId}` });
  // The Admin helper files it: one unique code, one place (agents/filing.ts). Filing never stops a quote; whatever is missed is filed on the next sweep.
  const code = await fileOutput(a, { kind: 'quote', ref: `quote:${quoteId}`, title: `Quote for ${client.name}`, folder: folderFor('quote', { client: client.name }) }).catch(() => undefined);
  return { status: 'drafted', quoteId, approvalId: out.approvalId!, margin, check, warnings, code };
}

// A quote becomes approved only once its approval card has been approved. It is never marked sent here.
export async function releaseQuote(a: Actor, quoteId: string) {
  const [out] = await a.dal.find<{ approval_id: string }>('agent_outputs', { id: quoteId, kind: 'quote_draft' });
  const [ap] = out ? await a.dal.find<{ status: string }>('approvals', { id: out.approval_id }) : [];
  if (ap?.status !== 'approved') throw new AccountError('this quote has not been approved');
  if (!(await a.dal.update('quotes', { status: 'approved' }, { id: quoteId, status: 'draft' }))) throw new AccountError('this quote is no longer a draft');
  await appendAudit(a.dal, { actor: a.profileId, action: 'quote.approved', entity: `quote:${quoteId}`, before: { status: 'draft' }, after: { status: 'approved' }, source: `approval:${out.approval_id}` });
}

// A message to the client (an order confirmation or a payment reminder), written from an approved quote with a fixed template: no model
// writes it, so it can only say what the quote says. It is a draft with a card; nothing is sent from here.
export async function draftClientMessage(a: Actor, m: { clientId: string; kind: 'confirmation' | 'reminder' | 'update' | 'followup' | 'reply' | 'meeting' | 'payment_request' | 'checkin' | 'renewal'; quoteId: string; text: string; note?: string; unchecked?: number }) {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: m.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  const id = randomUUID();
  const what = m.kind === 'confirmation' ? 'order confirmation' : m.kind === 'update' ? 'status update' : m.kind === 'followup' ? 'follow-up on the quote' : m.kind === 'meeting' ? 'follow-up after the meeting' : m.kind === 'reply' ? 'reply to their email' : m.kind === 'payment_request' ? 'invoice' : m.kind === 'checkin' ? 'friendly check-in' : m.kind === 'renewal' ? 'note about renewing' : 'payment reminder';
  // An invoice carries its own filing code as its number, so it is filed before the card is made and "{code}" in its text is filled in. Without a code the line is left out, never made up.
  let code: string | undefined;
  if (m.text.includes('{code}')) { code = await fileOutput(a, { kind: m.kind, ref: `message:${id}`, title: `${KINDS[m.kind].one} for ${client.name}`, folder: folderFor(m.kind, { client: client.name }) }).catch(() => undefined); m = { ...m, text: m.text.split('\n').filter((l) => code || !l.includes('{code}')).join('\n').replaceAll('{code}', code ?? '') }; }
  const out = await emit(a, 'sales', {
    id, kind: 'message_draft', outputType: 'message', v: NONE,
    content: { client_id: m.clientId, kind: m.kind, quote_id: m.quoteId, text: m.text, ...(m.unchecked !== undefined && { unchecked: m.unchecked }) }, // unchecked: how many claims the platform could not trace (a reply goes by itself only at 0)
    card: {
      step: 'message_review',
      change: `Approve this ${what} for ${client.name}?${m.note ? ` ${m.note}` : ''}`, before: null, after: { text: m.text },
      source: { type: 'message', ref: `message:${id}`, link: `/messages/${id}` },
      confidence: { score: 'pending', reason: m.kind === 'update' || m.kind === 'reply' || m.kind === 'meeting' ? 'Written by a model from what the business has on record; a person must read it.' : m.quoteId ? `Written from the approved quote with a fixed template (quote:${m.quoteId}); no model wrote it.` : 'Written with fixed wording from what the business has on record; no model wrote it.' },
      suggested_action: 'approve',
    },
  });
  code ??= await fileOutput(a, { kind: m.kind, ref: `message:${id}`, title: `${KINDS[m.kind].one} for ${client.name}`, folder: folderFor(m.kind, { client: client.name }) }).catch(() => undefined);
  return { messageId: id, approvalId: out.approvalId!, code, text: m.text };
}

// A message to a supplier about a client's order: the order itself, or a request for their price. Fixed wording from the approved quote (or the request the person
// typed); no model writes it. It sits in the client's chat with the usual card and one button; nothing is sent from here.
export async function draftSupplierMessage(a: Actor, m: { clientId: string; supplierIds: string[]; kind: 'supplier_order' | 'rfq' | 'supplier_chase'; quoteId: string; orderId?: string; text: string }) {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: m.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  const suppliers = (await a.dal.find<{ id: string; name: string; type: string }>('counterparties', { type: 'supplier' })).filter((s) => m.supplierIds.includes(s.id));
  if (!suppliers.length || suppliers.length !== m.supplierIds.length) throw new AccountError('no such supplier');
  const id = randomUUID();
  const names = suppliers.map((s) => s.name).join(', ');
  const out = await emit(a, 'sales', {
    id, kind: 'message_draft', outputType: 'message', v: NONE,
    content: { client_id: m.clientId, supplier_ids: m.supplierIds, order_id: m.orderId ?? null, kind: m.kind, quote_id: m.quoteId, text: m.text },
    card: {
      step: 'message_review',
      change: m.kind === 'rfq' ? `Approve asking ${suppliers.length === 1 ? names : `${suppliers.length} suppliers (${names})`} for a price, for ${client.name}?` : m.kind === 'supplier_chase' ? `Approve this reminder to ${names} about the order for ${client.name}?` : `Approve this order to ${names} for ${client.name}'s order?`,
      before: null, after: { text: m.text },
      source: { type: 'message', ref: `message:${id}`, link: `/messages/${id}` },
      confidence: { score: 'pending', reason: m.kind === 'rfq' || m.kind === 'supplier_chase' ? 'Written with fixed wording from the request you typed; no model wrote it.' : `Written from the approved quote with a fixed template (quote:${m.quoteId}); no model wrote it.` },
      suggested_action: 'approve',
    },
  });
  return { messageId: id, approvalId: out.approvalId! };
}
