import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { emit, gate, NONE } from './core.ts';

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

export interface QuoteLine { item: string; priceId: string; quantity?: number; markup?: number; sell?: number }
export type QuoteResult =
  | { status: 'incomplete'; problems: string[] }
  | { status: 'drafted'; quoteId: string; approvalId: string; margin: number | null; check: MarginCheck; warnings: string[] };
export type MarginCheck = { status: 'ok' | 'below' | 'threshold_not_set' | 'not_computed'; margin: number | null; threshold: number | null };

// Builds a quote from the price row of each line (`priceId`). Cost is that price; the quoted price is `sell`, or
// cost x (1 + `markup`). Each line keeps the price id and its source, so the order check can find it later. A line
// with no price, or one not valid yet, stops the quote: nothing is made from a guess. A price that has ended is
// warned about. The quoter may give a threshold for this quote; it wins over the organisation setting. Margin = (sell - cost) / cost over the whole quote, the same measure as the markup.
export async function draftQuote(a: Actor, q: { clientId: string; enquiryId?: string; lines: QuoteLine[]; threshold?: number }, now = new Date()): Promise<QuoteResult> {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: q.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  const problems: string[] = [], warnings: string[] = [];
  const lines: Record<string, unknown>[] = [];
  const currencies = new Set<string>();
  const today = now.toISOString().slice(0, 10);
  for (const l of q.lines) {
    const [p] = await a.dal.find<PriceRow>('prices', { id: l.priceId });
    const cost = p ? Number(p.value) : NaN;
    const sell = l.sell ?? (l.markup === undefined ? NaN : cost * (1 + l.markup));
    if (!p || !Number.isFinite(cost)) { problems.push(`No price on file for ${l.item}.`); continue; }
    if (!Number.isFinite(sell) || sell <= 0) { problems.push(`${l.item} needs a quoted price or a markup.`); continue; }
    if (day(p.valid_from) && day(p.valid_from)! > today) { problems.push(`The price for ${l.item} is not valid until ${day(p.valid_from)}.`); continue; }
    if (day(p.valid_to) && day(p.valid_to)! < today) warnings.push(`The price for ${l.item} ended on ${day(p.valid_to)}.`);
    currencies.add(p.currency);
    lines.push({
      item: l.item, price_id: p.id, cost, sell, quantity: l.quantity ?? 1, currency: p.currency, unit: p.unit,
      valid_from: day(p.valid_from), valid_to: day(p.valid_to), price_source: p.source_reference,
    });
  }
  if (!q.lines.length) problems.push('A quote needs at least one line.');
  if (problems.length) return { status: 'incomplete', problems };

  const one = currencies.size === 1;
  if (!one) warnings.push('The lines are not all in one currency, so the margin was not worked out.');
  const cost = lines.reduce((s, l) => s + (l.cost as number) * (l.quantity as number), 0);
  const gain = lines.reduce((s, l) => s + ((l.sell as number) - (l.cost as number)) * (l.quantity as number), 0);
  const margin = one && cost > 0 ? gain / cost : null;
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

  const quoteId = randomUUID();
  await a.dal.insert('quotes', { id: quoteId, client_id: q.clientId, items: lines, margin });
  const out = await emit(a, 'sales', {
    id: quoteId, kind: 'quote_draft', outputType: 'quote', v: NONE,
    content: { client_id: q.clientId, enquiry_id: q.enquiryId ?? null, lines, margin: check, warnings },
    card: {
      step: 'quote_review', stepType: 'request_approval',
      change: `Approve this quote for ${client.name}? Margin ${pct(margin)} over cost: ${verdict}${warnings.length ? ` ${warnings.join(' ')}` : ''}`,
      before: null, after: { lines, margin },
      source: { type: 'quote', ref: `quote:${quoteId}`, link: `/quotes/${quoteId}` },
      confidence: { score: 'pending', reason: `Worked out from ${lines.length} price(s) on file; ${check.status === 'ok' ? 'margin is within the threshold' : verdict}` },
      suggested_action: check.status === 'ok' ? 'approve' : check.status === 'below' ? 'reject' : 'edit',
    },
  });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'quote.drafted', entity: `quote:${quoteId}`, after: { margin: check, warnings, threshold_set_by_quoter: q.threshold !== undefined }, source: `quote:${quoteId}` });
  return { status: 'drafted', quoteId, approvalId: out.approvalId!, margin, check, warnings };
}

// A quote becomes approved only once its approval card has been approved. It is never marked sent here.
export async function releaseQuote(a: Actor, quoteId: string) {
  const [out] = await a.dal.find<{ approval_id: string }>('agent_outputs', { id: quoteId, kind: 'quote_draft' });
  const [ap] = out ? await a.dal.find<{ status: string }>('approvals', { id: out.approval_id }) : [];
  if (ap?.status !== 'approved') throw new AccountError('this quote has not been approved');
  if (!(await a.dal.update('quotes', { status: 'approved' }, { id: quoteId, status: 'draft' }))) throw new AccountError('this quote is no longer a draft');
  await appendAudit(a.dal, { actor: a.profileId, action: 'quote.approved', entity: `quote:${quoteId}`, before: { status: 'draft' }, after: { status: 'approved' }, source: `approval:${out.approval_id}` });
}
