import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { stageList } from '../chat/clients.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// Money (founder, 13 Nov 2026): what clients owe the business and what the business owes suppliers, from records the platform holds. No payment service is
// connected, so this is the team's word: a client is owed-by from Confirmed until the team marks them Paid, a supplier order is owed from the day it was approved
// until the team marks it paid. Partial payments are not subtracted; mark a client Paid when the money is all in. Admins only.
export interface MoneyView {
  receivables: { clientId: string; threadId: string | null; name: string; stage: string; days: number | null; amounts: { currency: string; total: number }[] }[];
  payables: { id: string; threadId: string | null; supplier: string; client: string; days: number | null; currency: string; total: number; status: string }[];
  totals: { receivable: { currency: string; total: number }[]; payable: { currency: string; total: number }[] };
  setUp: boolean; // false when the stage list has no "Confirmed" or "Paid", so what counts as owed cannot be told
}
const DAY = 86_400_000;
const sum = (rows: { currency: string; total: number }[]) => [...rows.reduce((m, r) => m.set(r.currency, (m.get(r.currency) ?? 0) + r.total), new Map<string, number>())].map(([currency, total]) => ({ currency, total })).sort((x, y) => x.currency.localeCompare(y.currency));

export async function moneyView(a: Actor, now = new Date()): Promise<MoneyView> {
  await requireAdmin(a);
  const stages = await stageList(a), from = stages.indexOf('Confirmed'), to = stages.indexOf('Paid');
  const setUp = from >= 0 && to > from;
  const threads = await a.dal.find<{ id: string; client_id: string | null }>('chat_threads');
  const threadOf = (clientId: string) => threads.find((x) => x.client_id === clientId)?.id ?? null;
  const names = new Map((await a.dal.find<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
  const audit = await a.dal.find<{ action: string; entity: string; at: Date | string; after: { stage?: string } | null }>('audit_log');
  const approvedAt = new Map(audit.filter((e) => e.action === 'quote.approved').map((e) => [e.entity.slice(6), new Date(e.at).getTime()]));
  const receivables: MoneyView['receivables'] = [];
  if (setUp) {
    const quotes = (await a.dal.find<{ id: string; client_id: string; status: string; items: { sell: number; quantity: number; currency: string }[] }>('quotes')).filter((q) => q.status === 'approved');
    for (const c of await a.dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' })) {
      const i = stages.indexOf(c.stage ?? stages[0]);
      if (i < from || i >= to) continue;
      const q = quotes.filter((x) => x.client_id === c.id).sort((x, y) => (approvedAt.get(y.id) ?? 0) - (approvedAt.get(x.id) ?? 0))[0];
      if (!q) continue;
      const since = audit.filter((e) => e.action === 'client.stage_changed' && e.entity === `counterparty:${c.id}` && e.after?.stage === 'Confirmed').map((e) => new Date(e.at).getTime()).sort((x, y) => y - x)[0] ?? approvedAt.get(q.id) ?? null;
      receivables.push({ clientId: c.id, threadId: threadOf(c.id), name: c.name, stage: c.stage ?? stages[0], days: since === null ? null : Math.max(0, Math.floor((now.getTime() - since) / DAY)), amounts: sum(q.items.map((l) => ({ currency: l.currency, total: l.sell * l.quantity }))) });
    }
  }
  const payables: MoneyView['payables'] = (await a.dal.find<{ id: string; client_id: string; supplier_id: string; currency: string; total: string | number; status: string; approved_at: Date | string | null }>('supplier_orders'))
    .filter((o) => o.status === 'approved' || o.status === 'sent')
    .map((o) => ({ id: o.id, threadId: threadOf(o.client_id), supplier: names.get(o.supplier_id) ?? 'A supplier', client: names.get(o.client_id) ?? 'a client', days: o.approved_at ? Math.max(0, Math.floor((now.getTime() - new Date(o.approved_at).getTime()) / DAY)) : null, currency: o.currency, total: Number(o.total), status: o.status }));
  receivables.sort((x, y) => (y.days ?? 0) - (x.days ?? 0));
  payables.sort((x, y) => (y.days ?? 0) - (x.days ?? 0));
  return { receivables, payables, setUp, totals: { receivable: sum(receivables.flatMap((r) => r.amounts)), payable: sum(payables) } };
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amounts = (xs: { currency: string; total: number }[]) => xs.map((x) => `${fmt(x.total)} ${x.currency}`).join(' + ') || '-';

export function moneyPage(c: Ctx, v: MoneyView, ok?: string): string {
  const age = (d: number | null) => (d === null ? '' : t(c.lang, 'money.days', { n: d }));
  const rec = v.receivables.map((r) => `<li>${r.threadId ? `<a href="/chat/t/${esc(r.threadId)}">${esc(r.name)}</a>` : esc(r.name)} <span class="stage">${esc(r.stage)}</span><br><strong>${esc(amounts(r.amounts))}</strong> <span class="muted">${esc(age(r.days))}</span></li>`).join('');
  const pay = v.payables.map((p) => `<li>${esc(p.supplier)} <span class="muted">${esc(t(c.lang, 'money.for', { client: p.client }))}</span><br><strong>${esc(amounts([{ currency: p.currency, total: p.total }]))}</strong> <span class="muted">${esc(age(p.days))}</span>`
    + `<form method="post" action="/settings/money/paid/${esc(p.id)}" class="inline"><button>${esc(t(c.lang, 'money.markPaid'))}</button></form></li>`).join('');
  return page(c, t(c.lang, 'money.title'), `<h1>${esc(t(c.lang, 'money.title'))}</h1>${ok ? `<p class="banner" role="status">${esc(t(c.lang, ok))}</p>` : ''}<p class="muted">${esc(t(c.lang, 'money.note'))}</p>`
    + (v.setUp ? '' : `<p class="banner error">${esc(t(c.lang, 'money.setup'))}</p>`)
    + `<h2>${esc(t(c.lang, 'money.owedToYou'))}: ${esc(amounts(v.totals.receivable))}</h2>${rec ? `<ul class="list">${rec}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.noneIn'))}</p>`}`
    + `<h2>${esc(t(c.lang, 'money.youOwe'))}: ${esc(amounts(v.totals.payable))}</h2>${pay ? `<ul class="list">${pay}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.noneOut'))}</p>`}`
    + `<p><a href="/settings">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'settings');
}
