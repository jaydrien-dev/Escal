import { getOrganisation } from '../accounts/organisation.ts';
import type { Actor } from '../accounts/accounts.ts';
import { LOST, stageList } from '../chat/clients.ts';
import { MIN_CLOSED_FOR_FIGURES, OLD_AFTER_DAYS } from '../config/asks.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The owner view (Session 13I): margin, exceptions, backlog and speed for the whole business, for admins, at the top of the Inbox.
// Honest by default: a figure that needs more data than exists says "not enough yet" and shows no number. Team level only: nothing here
// lists, ranks or divides work by person.
export interface OwnerView {
  margin: { quotes: number; below: number | null; threshold: number | null; belowClients: { name: string; href: string }[] };
  backlog: { stage: string; n: number; old: number }[];
  exceptions: { key: string; n: number; source: string; clients: { name: string; href: string }[] }[];
  speed: { closed: number; enough: boolean; medianDays: number | null };
  // This month, from records (founder, 13 Nov 2026): what was approved, and, where orders were placed with suppliers, what the business charged against what the orders cost.
  // Only what is known: a quote whose cost nobody typed is not counted, and currencies are never added together.
  profit: { range: string; month: string; approved: { n: number; revenue: number; currency: string } | null; ordered: { n: number; revenue: number; cost: number; margin: number | null; currency: string } | null; mixed: boolean; adhocNoCost: number };
}

const DAY = 86_400_000;

/** The time ranges for the money numbers: the calendar month (the default) or the last 7, 30, 90 or 365 days. */
export const RANGES = ['month', '7d', '30d', '90d', '12m'] as const;
const RANGE_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, '12m': 365 };
export async function ownerView(a: Actor, now = new Date(), range = 'month'): Promise<OwnerView | null> {
  if (a.role !== 'admin') return null;
  const stages = await stageList(a);
  const last = stages[stages.length - 1]; // the last stage is the end of a client's journey
  const clients = await a.dal.find<{ id: string; type: string; stage: string | null }>('counterparties', { type: 'client' });
  const audit = await a.dal.find<{ action: string; entity: string; at: Date | string; after: { stage?: string } | null }>('audit_log');
  const at = (e: { at: Date | string }) => new Date(e.at).getTime();
  const created = new Map(audit.filter((e) => e.action === 'client.created').map((e) => [e.entity.slice(13), at(e)]));
  const closedAt = new Map<string, number>();
  for (const e of audit) if (e.action === 'client.stage_changed') { const id = e.entity.slice(13); if (e.after?.stage === last) closedAt.set(id, at(e)); else closedAt.delete(id); }

  const threshold = (((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null }).margin_threshold ?? null;
  const quotes = (await a.dal.find<{ id: string; client_id: string; margin: string | number | null; status: string }>('quotes')).filter((q) => q.status !== 'rejected');
  const lowQuotes = threshold === null ? [] : quotes.filter((q) => q.margin !== null && Number(q.margin) < threshold);
  const below = threshold === null ? null : lowQuotes.length;
  // Every number links to the clients behind it: a client's own chat is the record (capped, grouped by client).
  const [names, threads] = await Promise.all([a.dal.find<{ id: string; name: string }>('counterparties', { type: 'client' }), a.dal.find<{ id: string; client_id: string | null }>('chat_threads')]);
  const links = (ids: string[]) => [...new Set(ids)].slice(0, 5).flatMap((id) => { const th = threads.find((x) => x.client_id === id); const n = names.find((x) => x.id === id); return th && n ? [{ name: n.name, href: `/chat/t/${th.id}/client` }] : []; });

  const live = clients.filter((c) => (c.stage ?? stages[0]) !== last && c.stage !== LOST);
  const backlog = stages.filter((s) => s !== last).map((s) => {
    const mine = live.filter((c) => (c.stage ?? stages[0]) === s);
    return { stage: s, n: mine.length, old: mine.filter((c) => created.has(c.id) && now.getTime() - created.get(c.id)! > OLD_AFTER_DAYS * DAY).length };
  });

  const escalated = (await a.dal.find<{ status: string }>('approvals', { status: 'escalated' })).length;
  const unchecked = await a.dal.find<{ counterparty_id: string }>('client_payments', { status: 'awaiting_check' });
  // An ended price used on purpose is an exception for as long as that quote is live (a rejected quote drops out, so it disappears once resolved).
  const liveQuote = new Map(quotes.map((q) => [`quote:${q.id}`, q.client_id]));
  const endedQuotes = audit.filter((e) => e.action === 'quote.drafted' && liveQuote.has(e.entity) && ((e.after as { ended_prices_accepted?: string[] } | null)?.ended_prices_accepted?.length ?? 0) > 0).map((e) => liveQuote.get(e.entity)!);
  // Anything unlike the usual workflow needs a person (founder, 10 Nov 2026): an order check that did not match, a difference between the
  // workflow and what people did, and above all a question nobody has answered. An open question older than OLD_AFTER_DAYS is counted again as old.
  const mismatches = (await a.dal.find<{ status: string }>('approvals', { step: 'confirmation_compare' })).filter((x) => x.status === 'pending' || x.status === 'escalated').length;
  const open = await a.dal.find<{ kind: string; created_at: Date | string }>('inbox_items', { status: 'open' });
  const questions = open.filter((i) => ['step_question', 'job_question', 'done_by_hand'].includes(i.kind));
  const oldQuestions = questions.filter((i) => now.getTime() - new Date(i.created_at).getTime() > OLD_AFTER_DAYS * DAY).length;
  const differences = open.filter((i) => i.kind === 'shadow_difference').length;
  const exceptions = [
    { key: 'owner.exc.questions', n: questions.length, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.oldQuestions', n: oldQuestions, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.mismatch', n: mismatches, source: 'owner.src.orders', clients: [] },
    { key: 'owner.exc.differences', n: differences, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.escalated', n: escalated, source: 'owner.src.approvals', clients: [] },
    { key: 'owner.exc.payments', n: unchecked.length, source: 'owner.src.payments', clients: links(unchecked.map((p) => p.counterparty_id)) },
    { key: 'owner.exc.ended', n: endedQuotes.length, source: 'owner.src.quotes', clients: links(endedQuotes) },
  ].filter((x) => x.n > 0);

  const days = clients.filter((c) => closedAt.has(c.id) && created.has(c.id)).map((c) => (closedAt.get(c.id)! - created.get(c.id)!) / DAY).sort((x, y) => x - y);
  const enough = days.length >= MIN_CLOSED_FOR_FIGURES;
  const median = enough ? (days.length % 2 ? days[(days.length - 1) / 2] : (days[days.length / 2 - 1] + days[days.length / 2]) / 2) : null;
  return { margin: { quotes: quotes.length, below, threshold, belowClients: links(lowQuotes.map((q) => q.client_id)) }, backlog, exceptions, speed: { closed: days.length, enough, medianDays: median }, profit: await profitOf(a, audit, now, (RANGES as readonly string[]).includes(range) ? range : 'month') };
}

type Line = { sell: number; quantity: number; cost: number | null; currency: string; price_id: string | null; adhoc?: boolean };
async function profitOf(a: Actor, audit: { action: string; entity: string; at: Date | string }[], now: Date, range: string): Promise<OwnerView['profit']> {
  const month = now.toISOString().slice(0, 7), days = RANGE_DAYS[range];
  const inRange = (e: { at: Date | string }) => days ? now.getTime() - new Date(e.at).getTime() < days * DAY && new Date(e.at) <= now : new Date(e.at).toISOString().slice(0, 7) === month;
  const approvedIn = new Set(audit.filter((e) => e.action === 'quote.approved' && inRange(e)).map((e) => e.entity.slice(6)));
  const quotes = (await a.dal.find<{ id: string; status: string; items: Line[] }>('quotes')).filter((q) => approvedIn.has(q.id) && q.status === 'approved' && q.items.length);
  const orders = (await a.dal.find<{ quote_id: string; total: string | number; currency: string; status: string }>('supplier_orders')).filter((o) => ['approved', 'sent', 'paid'].includes(o.status));
  const supplierOf = new Map((await a.dal.find<{ id: string; counterparty_id: string }>('prices')).map((p) => [p.id, p.counterparty_id]));
  const ordersBySupplier = await a.dal.find<{ quote_id: string; supplier_id: string }>('supplier_orders');
  const sum = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  const approved = new Map<string, number>(), count = new Map<string, number>();
  const ordRev = new Map<string, number>(), ordCost = new Map<string, number>(), ordN = new Map<string, number>();
  let adhocNoCost = 0;
  for (const q of quotes) {
    adhocNoCost += q.items.filter((l) => l.adhoc && l.cost === null).length;
    const cur = new Set(q.items.map((l) => l.currency));
    if (cur.size !== 1) continue; // lines in different currencies are not added together
    const c = q.items[0].currency;
    sum(approved, c, q.items.reduce((x, l) => x + l.sell * l.quantity, 0)); sum(count, c, 1);
    const mine = orders.filter((o) => o.quote_id === q.id && o.currency === c);
    if (!mine.length) continue;
    const suppliers = new Set(ordersBySupplier.filter((o) => o.quote_id === q.id).map((o) => o.supplier_id));
    const covered = q.items.filter((l) => l.price_id && suppliers.has(supplierOf.get(l.price_id) ?? ''));
    if (!covered.length) continue;
    sum(ordRev, c, covered.reduce((x, l) => x + l.sell * l.quantity, 0)); sum(ordCost, c, mine.reduce((x, o) => x + Number(o.total), 0)); sum(ordN, c, 1);
  }
  const top = (m: Map<string, number>) => [...m.entries()].sort((x, y) => y[1] - x[1])[0];
  const ta = top(approved), to = top(ordRev);
  return {
    range, month, mixed: approved.size > 1 || ordRev.size > 1, adhocNoCost,
    approved: ta ? { n: count.get(ta[0])!, revenue: ta[1], currency: ta[0] } : null,
    ordered: to ? { n: ordN.get(to[0])!, revenue: to[1], cost: ordCost.get(to[0])!, margin: ordCost.get(to[0])! > 0 ? (to[1] - ordCost.get(to[0])!) / ordCost.get(to[0])! : null, currency: to[0] } : null,
  };
}

export function ownerHtml(c: Ctx, v: OwnerView): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const margin = v.margin.quotes === 0 ? t(c.lang, 'owner.margin.none')
    : v.margin.threshold === null ? t(c.lang, 'owner.margin.noThreshold', { n: v.margin.quotes })
    : t(c.lang, 'owner.margin.line', { n: v.margin.quotes, below: v.margin.below ?? 0, pct: pct(v.margin.threshold) });
  const open = (l: { name: string; href: string }[]) => (l.length ? `<p class="muted">${l.map((x) => `<a href="${esc(x.href)}">${esc(x.name)}</a>`).join(' · ')}</p>` : '');
  const speed = v.speed.enough ? t(c.lang, 'owner.speed.line', { days: (v.speed.medianDays ?? 0).toFixed(1), n: v.speed.closed }) : t(c.lang, 'owner.speed.notEnough', { n: v.speed.closed, min: MIN_CLOSED_FOR_FIGURES });
  const m = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 });
  const p = v.profit;
  const profit = !p.approved ? t(c.lang, p.range === 'month' ? 'owner.profit.none' : 'owner.profit.noneRange')
    : [t(c.lang, 'owner.profit.approved', { n: p.approved.n, rev: `${m(p.approved.revenue)} ${p.approved.currency}` }),
      p.ordered && p.ordered.margin !== null ? t(c.lang, 'owner.profit.ordered', { n: p.ordered.n, rev: `${m(p.ordered.revenue)} ${p.ordered.currency}`, cost: `${m(p.ordered.cost)} ${p.ordered.currency}`, pct: pct(p.ordered.margin) }) : t(c.lang, 'owner.profit.noOrders'),
      ...(p.adhocNoCost ? [t(c.lang, 'owner.profit.adhoc', { n: p.adhocNoCost })] : []), ...(p.mixed ? [t(c.lang, 'owner.profit.mixed')] : [])].join(' ');
  return `<details class="fold"><summary>${esc(t(c.lang, 'owner.title'))}</summary>`
    + `<h3>${esc(t(c.lang, 'owner.margin'))}</h3><p>${esc(margin)}</p>${open(v.margin.belowClients)}<p class="muted">${esc(t(c.lang, 'owner.margin.note'))}</p>`
    + `<h3>${esc(t(c.lang, v.profit.range === 'month' ? 'owner.profit' : 'owner.profit.title'))}</h3><nav class="seg chips" aria-label="${esc(t(c.lang, 'owner.range'))}">${RANGES.map((r) => `<a href="/inbox${r === 'month' ? '' : `?range=${r}`}"${r === v.profit.range ? ' aria-current="page"' : ''}>${esc(t(c.lang, `owner.range.${r}`))}</a>`).join('')}</nav><p>${esc(profit)}</p>`
    + `<h3>${esc(t(c.lang, 'owner.exceptions'))}</h3>` + (v.exceptions.length ? `<ul class="list">${v.exceptions.map((x) => `<li>${esc(t(c.lang, x.key, { n: x.n }))} <span class="muted">${esc(t(c.lang, 'owner.source', { src: t(c.lang, x.source) }))}</span>${open(x.clients)}</li>`).join('')}</ul>` : `<p>${esc(t(c.lang, 'owner.exc.none'))}</p>`)
    + `<h3>${esc(t(c.lang, 'owner.backlog'))}</h3><ul class="list">${v.backlog.map((b) => `<li>${esc(b.stage)}: ${b.n}${b.old ? ` · ${esc(t(c.lang, 'owner.old', { n: b.old, days: OLD_AFTER_DAYS }))}` : ''}</li>`).join('')}</ul>`
    + `<h3>${esc(t(c.lang, 'owner.speed'))}</h3><p>${esc(speed)}</p><p class="muted">${esc(t(c.lang, 'owner.teamOnly'))}</p></details>`;
}
