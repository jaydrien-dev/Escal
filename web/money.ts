import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { hasOwnKey, hasWebhookSecret } from '../accounting/stripe.ts';
import { accountingOn, fromMinor, moneyView as seenView, ymd } from '../accounting/accounting.ts';
import { stageList } from '../chat/clients.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx, type Tab } from './pages.ts';

// Money (founder, 13 Nov 2026): what clients owe the business and what the business owes suppliers, from records the platform holds. No payment service is
// connected, so this is the team's word: a client is owed-by from Confirmed until the team marks them Paid, a supplier order is owed from the day it was approved
// until the team marks it paid. Partial payments are not subtracted; mark a client Paid when the money is all in. Admins only.
export interface MoneyView {
  receivables: { clientId: string; threadId: string | null; name: string; stage: string; days: number | null; amounts: { currency: string; total: number }[] }[];
  payables: { id: string; threadId: string | null; supplier: string; client: string; days: number | null; currency: string; total: number; status: string }[];
  totals: { receivable: { currency: string; total: number }[]; payable: { currency: string; total: number }[] };
  acc: { on: boolean; hook: boolean; hookPath: string; ownKey: boolean; hostKey: boolean; days: number; deadlines: { id: string; title: string; kind: string; due: string; n: number; owedTo: string | null; amount: string | null; late: boolean }[]; totals: { currency: string; in: string; out: string }[] };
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
  // Deadlines and the money the payment service and the person's records show (accounting helper, 17 Nov 2026): from records only.
  const on = await accountingOn(a), seen = on ? await seenView(a, 30, now) : null, today = now.toISOString().slice(0, 10);
  const acc: MoneyView['acc'] = { on, hook: await hasWebhookSecret(a), hookPath: `/webhooks/stripe/${a.dal.tenantId}`, ownKey: await hasOwnKey(a), hostKey: !!process.env.STRIPE_API_KEY?.trim(), days: 30, deadlines: (seen?.open ?? []).slice(0, 40).map((d) => ({ id: d.id, title: d.title, kind: d.kind, due: ymd(d.due_on), n: Math.round((Date.parse(ymd(d.due_on) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY), owedTo: d.owed_to, amount: d.amount_minor !== null && d.currency ? `${fromMinor(d.amount_minor, d.currency)} ${d.currency}` : null, late: ymd(d.due_on) < today })),
    totals: Object.entries(seen?.totals ?? {}).map(([currency, x]) => ({ currency, in: fromMinor(x.in, currency), out: fromMinor(x.out, currency) })) };
  return { receivables, payables, setUp, acc, totals: { receivable: sum(receivables.flatMap((r) => r.amounts)), payable: sum(payables) } };
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amounts = (xs: { currency: string; total: number }[]) => xs.map((x) => `${fmt(x.total)} ${x.currency}`).join(' + ') || '-';

export function moneyPage(c: Ctx, v: MoneyView, ok?: string, err?: string, opts: { tab?: Tab; head?: string } = {}): string {
  const age = (d: number | null) => (d === null ? '' : t(c.lang, 'money.days', { n: d }));
  const rec = v.receivables.map((r) => `<li>${r.threadId ? `<a href="/chat/t/${esc(r.threadId)}">${esc(r.name)}</a>` : esc(r.name)} <span class="stage">${esc(r.stage)}</span><br><strong>${esc(amounts(r.amounts))}</strong> <span class="muted">${esc(age(r.days))}</span></li>`).join('');
  const pay = v.payables.map((p) => `<li>${esc(p.supplier)} <span class="muted">${esc(t(c.lang, 'money.for', { client: p.client }))}</span><br><strong>${esc(amounts([{ currency: p.currency, total: p.total }]))}</strong> <span class="muted">${esc(age(p.days))}</span>`
    + `<form method="post" action="/settings/money/paid/${esc(p.id)}" class="inline"><button>${esc(t(c.lang, 'money.markPaid'))}</button></form></li>`).join('');
  const dl = v.acc.deadlines.map((d) => `<li><strong>${esc(d.title)}</strong> <span class="muted">${esc(d.kind)}${d.owedTo ? ` · ${esc(d.owedTo)}` : ''}${d.amount ? ` · ${esc(d.amount)}` : ''}</span><br>${d.late ? `<span class="tag">${esc(t(c.lang, 'money.dl.missed'))}</span> ` : ''}${esc(d.due)} · ${esc(d.n === 0 ? t(c.lang, 'money.dl.today') : d.n < 0 ? t(c.lang, 'money.dl.ago', { n: -d.n }) : t(c.lang, 'money.dl.in', { n: d.n }))}</li>`).join('');
  // A business's own read-only Stripe key: written here, sealed, never shown again. Read only: the platform refuses a key that can move money.
  const stripe = v.acc.on ? `<h2>${esc(t(c.lang, 'money.stripe.title'))}</h2><p class="muted">${esc(t(c.lang, 'money.stripe.intro'))}</p>`
    + `<p>${esc(t(c.lang, v.acc.ownKey ? 'money.stripe.own' : v.acc.hostKey ? 'money.stripe.host' : 'money.stripe.none'))}</p>`
    + `<form method="post" action="/settings/money/stripe"><p><label>${esc(t(c.lang, 'money.stripe.key'))}<input name="key" type="password" autocomplete="off" required placeholder="rk_live_..."></label></p><button>${esc(t(c.lang, 'money.stripe.save'))}</button></form>`
    + (v.acc.ownKey ? `<form method="post" action="/settings/money/stripe/remove" class="inline"><button>${esc(t(c.lang, 'money.stripe.remove'))}</button></form>` : '')
    + (v.acc.ownKey || v.acc.hostKey ? `<form method="post" action="/settings/money/stripe/read" class="inline"><button class="primary">${esc(t(c.lang, 'money.stripe.read'))}</button></form>` : '')
    + `<h3>${esc(t(c.lang, 'money.hook.title'))}</h3><p class="muted">${esc(t(c.lang, 'money.hook.intro'))}</p><p><code>${esc(v.acc.hookPath)}</code></p><p>${esc(t(c.lang, v.acc.hook ? 'money.hook.saved' : 'money.hook.none'))}</p>`
    + `<form method="post" action="/settings/money/stripe/hook"><p><label>${esc(t(c.lang, 'money.hook.key'))}<input name="secret" type="password" autocomplete="off" required placeholder="whsec_..."></label></p><button>${esc(t(c.lang, 'money.hook.save'))}</button></form>`
    + (v.acc.hook ? `<form method="post" action="/settings/money/stripe/hook/remove" class="inline"><button>${esc(t(c.lang, 'money.hook.remove'))}</button></form>` : '') : '';
  const seen = v.acc.on ? `<h2>${esc(t(c.lang, 'money.dl.title'))}</h2>${dl ? `<ul class="list">${dl}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.dl.none'))}</p>`}<h2>${esc(t(c.lang, 'money.seen.title', { n: v.acc.days }))}</h2>`
    + (v.acc.totals.length ? `<ul class="list">${v.acc.totals.map((x) => `<li>${esc(x.currency)}: ${esc(t(c.lang, 'money.seen.line', { in: x.in, out: x.out }))}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.seen.none'))}</p>`) + `<p class="muted">${esc(t(c.lang, 'money.seen.note'))}</p>${stripe}` : `<p class="muted">${esc(t(c.lang, 'money.accOff'))}</p><form method="post" action="/settings/money/accounting"><button class="primary">${esc(t(c.lang, 'money.accOn'))}</button></form>`;
  return page(c, t(c.lang, 'money.title'), `${opts.head ?? ''}<h1>${esc(t(c.lang, 'money.title'))}</h1>${ok ? `<p class="banner" role="status">${esc(ok.startsWith('money.stripe.read:') ? t(c.lang, 'money.stripe.readDone', { n: ok.split(':')[1] }) : t(c.lang, ok))}</p>` : ''}${err ? `<p class="banner error" role="alert">${esc(err)}</p>` : ''}<p class="muted">${esc(t(c.lang, 'money.note'))}</p>`
    + (v.setUp ? '' : `<p class="banner error">${esc(t(c.lang, 'money.setup'))}</p>`)
    + seen
    + `<h2>${esc(t(c.lang, 'money.owedToYou'))}: ${esc(amounts(v.totals.receivable))}</h2>${rec ? `<ul class="list">${rec}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.noneIn'))}</p>`}`
    + `<h2>${esc(t(c.lang, 'money.youOwe'))}: ${esc(amounts(v.totals.payable))}</h2>${pay ? `<ul class="list">${pay}</ul>` : `<p class="muted">${esc(t(c.lang, 'money.noneOut'))}</p>`}`
    + (opts.tab ? '' : `<p><a href="/organisation/settings">${esc(t(c.lang, 'audit.back'))}</a></p>`), opts.tab ?? 'settings');
}
