import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { getFact, listItems } from '../memory/memory.ts';
import { emit, gate, NONE } from './core.ts';

// Sales (spec 6): enquiry intake, quote drafts from current prices, margin check. A quote stays a draft
// until a person approves its card; even then it is only marked approved. Nothing is sent from here.

// The margin threshold is the tenant's own, set by an admin (Settings). It is a share of the quoted price,
// for example 0.15 for 15%. No default is built in: unset means a person decides every quote (spec: no guessed thresholds).
export async function setMarginThreshold(a: Actor, share: number | null) {
  if (share !== null && !(share >= 0 && share < 1)) throw new AccountError('the margin threshold is a share of the price between 0 and 1');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, margin_threshold: share } });
}
const threshold = async (a: Actor) => (((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null }).margin_threshold ?? null;

const PRICE = 'price';

// Records an enquiry as a draft and says which requested items already have a current price on file.
export async function intakeEnquiry(a: Actor, e: { clientId: string; items: { item: string; quantity?: number }[]; sourceRef: string }) {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: e.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  if (!e.sourceRef.trim() || !e.items.length) throw new AccountError('an enquiry needs a source and at least one item');
  const prices = await listItems(a, { type: 'fact', field: PRICE, status: 'current' });
  const items = e.items.map((i) => ({ ...i, price_keys: prices.filter((p) => p.entity_key?.endsWith(`/${i.item}`) && !p.restricted).map((p) => p.entity_key) }));
  const out = await emit(a, 'sales', { kind: 'enquiry', v: NONE, content: { client_id: e.clientId, client: client.name, items, source: e.sourceRef } });
  return { enquiryId: out.id, items, missingPrice: items.filter((i) => !i.price_keys.length).map((i) => i.item) };
}

export interface QuoteLine { item: string; priceKey: string; quantity?: number; markup?: number; sell?: number }
export type QuoteResult =
  | { status: 'incomplete'; problems: string[] }
  | { status: 'drafted'; quoteId: string; approvalId: string; margin: number | null; check: MarginCheck; warnings: string[] };
export type MarginCheck = { status: 'ok' | 'below' | 'threshold_not_set' | 'not_computed'; margin: number | null; threshold: number | null };

// Builds a quote from the current price fact of each line (`priceKey` is the supplier-and-item key in memory).
// Cost is that fact's value; the quoted price is `sell`, or cost plus `markup` (0.2 = 20% on cost). Verified facts
// carry no label; others are labelled on the card. A line with no current price stops the quote: nothing is
// made from a guess. Margin = (sell - cost) / sell over the whole quote.
export async function draftQuote(a: Actor, q: { clientId: string; enquiryId?: string; lines: QuoteLine[] }, now = new Date()): Promise<QuoteResult> {
  await gate(a, 'sales');
  const [client] = await a.dal.find<{ name: string; type: string }>('counterparties', { id: q.clientId });
  if (client?.type !== 'client') throw new AccountError('no such client');
  const problems: string[] = [], warnings: string[] = [];
  const lines: Record<string, unknown>[] = [];
  const used: string[] = [];
  const currencies = new Set<string | null>();
  const today = now.toISOString().slice(0, 10);
  for (const l of q.lines) {
    const f = await getFact(a, l.priceKey, PRICE);
    const cost = f ? Number(f.value) : NaN;
    const sell = l.sell ?? (l.markup === undefined ? NaN : cost * (1 + l.markup));
    if (!f || !Number.isFinite(cost)) { problems.push(`No current price on file for ${l.item}.`); continue; }
    if (!Number.isFinite(sell) || sell <= 0) { problems.push(`${l.item} needs a quoted price or a markup.`); continue; }
    if (f.valid_to && new Date(f.valid_to).toISOString().slice(0, 10) < today) warnings.push(`The price for ${l.item} ended on ${new Date(f.valid_to).toISOString().slice(0, 10)}.`);
    if (f.trust_level !== 'verified') warnings.push(`The price for ${l.item} is ${f.trust_label}.`);
    currencies.add(f.currency);
    used.push(f.id);
    lines.push({ item: l.item, memory_item_id: f.id, cost, sell, quantity: l.quantity ?? 1, currency: f.currency, unit: f.unit, trust: f.trust_level, valid_to: f.valid_to ? new Date(f.valid_to).toISOString().slice(0, 10) : null });
  }
  if (!q.lines.length) problems.push('A quote needs at least one line.');
  if (problems.length) return { status: 'incomplete', problems };

  const one = currencies.size === 1 && !currencies.has(null);
  if (!one) warnings.push('The lines are not all in one known currency, so the margin was not worked out.');
  const total = lines.reduce((s, l) => s + (l.sell as number) * (l.quantity as number), 0);
  const margin = one ? lines.reduce((s, l) => s + ((l.sell as number) - (l.cost as number)) * (l.quantity as number), 0) / total : null;
  const t = await threshold(a);
  const check: MarginCheck = margin === null ? { status: 'not_computed', margin, threshold: t }
    : t === null ? { status: 'threshold_not_set', margin, threshold: t }
    : { status: margin < t ? 'below' : 'ok', margin, threshold: t };
  const pct = (x: number | null) => (x === null ? 'unknown' : `${(x * 100).toFixed(1)}%`);
  const verdict = check.status === 'below' ? `BELOW the margin threshold (${pct(t)}).`
    : check.status === 'ok' ? `Above the margin threshold (${pct(t)}).`
    : check.status === 'threshold_not_set' ? 'No margin threshold is set, so a person must judge it.' : 'Margin could not be worked out.';

  const quoteId = randomUUID();
  await a.dal.insert('quotes', { id: quoteId, client_id: q.clientId, items: lines, margin });
  const out = await emit(a, 'sales', {
    id: quoteId, kind: 'quote_draft', outputType: 'quote', v: NONE, memoryItemIds: used,
    content: { client_id: q.clientId, enquiry_id: q.enquiryId ?? null, lines, margin: check, warnings },
    card: {
      step: 'quote_review', stepType: 'request_approval',
      change: `Approve this quote for ${client.name}? Margin ${pct(margin)}: ${verdict}${warnings.length ? ` ${warnings.join(' ')}` : ''}`,
      before: null, after: { lines, margin },
      source: { type: 'quote', ref: `quote:${quoteId}`, link: `/quotes/${quoteId}` },
      confidence: { score: 'pending', reason: `Worked out from ${used.length} price fact(s) on file; ${check.status === 'ok' ? 'margin is within the threshold' : verdict}` },
      suggested_action: check.status === 'ok' ? 'approve' : check.status === 'below' ? 'reject' : 'edit',
    },
  });
  await appendAudit(a.dal, { actor: 'agent:sales', action: 'quote.drafted', entity: `quote:${quoteId}`, after: { margin: check, warnings }, source: `quote:${quoteId}` });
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
