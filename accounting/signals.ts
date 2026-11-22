import type { Actor } from '../accounts/accounts.ts';
import { AccountError } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { raiseAlert } from '../agents/loops.ts';
import { appendAudit } from '../audit/audit.ts';
import type { FetchOpts } from '../integrations/net.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { accountingOn, fromMinor, toMinor, ymd } from './accounting.ts';
import { ownConnection, syncStripe } from './stripe.ts';

// Signals from the outside (Session 28): money that really arrived, read on a timer from the payment service with the business's own read-only key.
// Each new payment becomes ONE alert whose source is the money record (which carries the Stripe id). The platform does not guess which client it is for
// and does not mark anything Paid: a person says so in the client's chat. A read that fails is said so (audit; an alert if the business saved its own key), never skipped silently.
const EVERY_MS = 30 * 60_000, RECENT_DAYS = 3, MAX_ALERTS = 10; // placeholders: how often, how far back an alert is still news, how many per read
export const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'admin', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const ZERO = new Set(['JPY', 'KRW', 'VND']); // the same zero-decimal currencies as accounting.ts
const lastRun = new Map<string, number>();
type Rec = { id: string; kind: string; source: string; party: string | null; amount_minor: number | string; currency: string; occurred_on: Date | string };
type Quote = { id: string; client_id: string; status: string; items: { sell: number; quantity: number; currency: string }[] };

export async function sweepSignals(dal: TenantDal, env: Record<string, string | undefined> = process.env, net: FetchOpts = {}, now = new Date()): Promise<number> {
  const a = system(dal);
  if (await allPaused(dal) || !(await accountingOn(a))) return 0;
  const conn = await ownConnection(a);
  if (!conn && !env.STRIPE_API_KEY?.trim()) return 0; // nothing connected: not a fault, nothing to read
  const before = new Set((await dal.find<Rec>('money_records')).map((r) => r.id));
  try { await syncStripe(a, env, net); } catch (e) {
    if (!(e instanceof AccountError)) throw e;
    await appendAudit(dal, { actor: 'agent:accounting', action: 'signals.unreadable', entity: `tenant:${dal.tenantId}`, after: { why: e.message.slice(0, 200) } });
    if (conn) await raiseAlert(dal, { id: 'signals', agent: 'accounting' }, { key: `stripe_unreadable:${now.toISOString().slice(0, 10)}`, source: `connection:${conn.id}`, link: '/settings/money', urgent: false,
      summary: 'Payments could not be read from Stripe', reason: `${e.message} Until this is fixed, no payment will show up here by itself, and nothing is assumed.` });
    return 0;
  }
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  // A match is only a pointer: an approved or sent quote of a client with no payment marked yet, whose total equals the payment exactly, in the same currency. Exactly one such client or none; two is not guessed between.
  const paid = new Set((await dal.find<{ counterparty_id: string; status: string }>('client_payments')).filter((p) => p.status !== 'not_received').map((p) => p.counterparty_id));
  const quotes = (await dal.find<{ client_id: string; status: string; items: { sell: number; quantity: number; currency: string }[] }>('quotes')).filter((q) => ['approved', 'sent'].includes(q.status) && !paid.has(q.client_id) && q.items.length && q.items.every((l) => l.currency?.toUpperCase() === q.items[0].currency?.toUpperCase()));
  const clientsFor = (r: Rec) => [...new Set(quotes.filter((q) => q.items[0].currency.toUpperCase() === r.currency.toUpperCase() && toMinor(q.items.reduce((s, l) => s + l.sell * l.quantity, 0), r.currency.toUpperCase()) === Number(r.amount_minor)).map((q) => q.client_id))];
  // A reference the payer was asked to quote (the invoice code, or a quote code) names a quote exactly: that is a strong match, so it can mark the client as paid by itself (still waiting for an admin when
  // that setting is on). Part payments add up. Without a reference only an exact amount can point at a client, and that stays a card for a person, as before.
  const codeCache = new Map<string, Quote | null>();
  const quoteFor = async (code: string | null): Promise<Quote | null> => {
    if (!code) return null;
    if (codeCache.has(code)) return codeCache.get(code)!;
    let found: Quote | null = null;
    const [f] = await dal.find<{ ref: string }>('filing_codes', { code });
    const [kind, id] = (f?.ref ?? '').split(':');
    let quoteId = kind === 'quote' ? id : undefined;
    if (kind === 'message' && id) quoteId = ((await dal.find<{ content: { quote_id?: string } }>('agent_outputs', { id }))[0]?.content?.quote_id) || undefined;
    if (quoteId) found = (await dal.find<Quote>('quotes', { id: quoteId }))[0] ?? null;
    codeCache.set(code, found);
    return found;
  };
  const totalMinor = (q: Quote) => q.items.reduce((sum, l) => sum + toMinor(l.sell * l.quantity, q.items[0].currency.toUpperCase()), 0);
  let n = 0;
  const fresh = (await dal.find<Rec>('money_records')).filter((x) => !before.has(x.id) && x.source.startsWith('stripe:') && ymd(x.occurred_on) >= since).slice(0, MAX_ALERTS);
  for (const r of fresh) {
    const amt = `${fromMinor(Number(r.amount_minor), r.currency)} ${r.currency}`, on = ymd(r.occurred_on);
    if (r.kind === 'refund') {
      if (await raiseAlert(dal, { id: 'signals', agent: 'accounting' }, { key: `refund:${r.id}`, source: `money_record:${r.id}`, link: '/settings/money', lane: 'work',
        summary: `A refund of ${amt} went out on ${on}`, reason: `Read from Stripe (${r.source}). The platform does not know which client it was for unless a person says so. Nothing was changed.` })) n++;
      continue;
    }
    if (r.kind !== 'payment_in') continue;
    const q = await quoteFor(r.party ?? null), cur = q?.items[0]?.currency?.toUpperCase();
    if (q && cur === r.currency.toUpperCase() && q.items.length) {
      const total = totalMinor(q);
      let got = 0;
      for (const m of (await dal.find<Rec>('money_records')).filter((x) => x.kind === 'payment_in' && x.currency.toUpperCase() === cur && x.party)) if ((await quoteFor(m.party ?? null))?.id === q.id) got += Number(m.amount_minor);
      const [c] = await dal.find<{ name: string }>('counterparties', { id: q.client_id }), th = (await dal.find<{ id: string }>('chat_threads', { client_id: q.client_id }))[0];
      const marked = (await dal.find<{ status: string }>('client_payments', { counterparty_id: q.client_id })).some((p) => p.status !== 'not_received');
      const left = total - got, link = th ? `/chat/t/${th.id}` : '/settings/money';
      if (got >= total && !marked && th) {
        await (await import('../chat/session.ts')).markPayment(a, th.id, { received: true, amount: total / (ZERO.has(cur) ? 1 : 100), currency: cur, seen: r.source, via: 'The payment service' });
        await appendAudit(dal, { actor: 'system:stripe', action: 'payment.auto_marked', entity: `counterparty:${q.client_id}`, source: `money_record:${r.id}`, after: { reference: r.party, total, got } });
        if (await raiseAlert(dal, { id: 'signals', agent: 'accounting' }, { key: `payment_in:${r.id}`, source: `money_record:${r.id}`, link, lane: 'work', summary: `${c?.name ?? 'A client'} has paid in full (${amt}, reference ${r.party})`,
          reason: `Stripe shows ${amt} on ${on} (${r.source}) with the reference ${r.party}, which the invoice asked them to quote. Together that covers the whole quote, so it was marked received. If it is wrong, say so in their chat.` })) n++;
      } else if (await raiseAlert(dal, { id: 'signals', agent: 'accounting' }, { key: `payment_in:${r.id}`, source: `money_record:${r.id}`, link, lane: 'work',
        summary: marked ? `Another payment of ${amt} came in for ${c?.name ?? 'a client'} (reference ${r.party})` : `A part payment of ${amt} came in for ${c?.name ?? 'a client'}: ${fromMinor(Math.max(left, 0), cur)} ${cur} still due`,
        reason: `Stripe shows ${amt} on ${on} (${r.source}) with the reference ${r.party}. ${marked ? 'That client is already marked as paid.' : `So far ${fromMinor(got, cur)} of ${fromMinor(total, cur)} ${cur} has arrived under this reference. It is marked paid only when the whole amount is there.`}` })) n++;
      continue;
    }
    const who = clientsFor(r), c = who.length === 1 ? (await dal.find<{ name: string }>('counterparties', { id: who[0] }))[0] : undefined;
    const th = c ? (await dal.find<{ id: string }>('chat_threads', { client_id: who[0] }))[0] : undefined;
    const raised = await raiseAlert(dal, { id: 'signals', agent: 'accounting' }, { key: `payment_in:${r.id}`, source: `money_record:${r.id}`, link: th ? `/chat/t/${th.id}` : '/settings/money', lane: 'work',
      summary: c ? `A payment of ${amt} arrived on ${on} and matches ${c.name}'s quote` : `A payment of ${amt} reached your payment account on ${on}`,
      reason: c ? `Read from Stripe with your read-only key (${r.source}). The amount and currency equal ${c.name}'s quote exactly, and nothing else does. That is a pointer, not proof it is theirs: a card in their chat marks it received if you say "Do it". Nothing was marked paid.`
        : `Read from Stripe with your read-only key (${r.source}). ${who.length > 1 ? 'More than one client has a quote of exactly this amount, so none is guessed.' : 'No quote of a client matches it exactly.'} If you know who it is from, say so in that client's chat. Nothing was marked paid.` });
    if (raised) n++;
    if (raised && c && th) {
      // The one client whose open quote equals this payment exactly, in the same currency, and nobody else's does: marked received by itself (founder, 20 Nov 2026). The admin-check setting still applies; it is audited and said plainly in the chat.
      await (await import('../chat/session.ts')).markPayment(a, th.id, { received: true, amount: Number(r.amount_minor) / (ZERO.has(r.currency.toUpperCase()) ? 1 : 100), currency: r.currency, seen: r.source, via: 'The payment service', exact: true });
      await appendAudit(dal, { actor: 'system:stripe', action: 'payment.auto_marked', entity: `counterparty:${who[0]}`, source: `money_record:${r.id}`, after: { reference: null, exact_amount: true } });
    }
  }
  return n;
}

export async function sweepSignalsOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < EVERY_MS) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepSignals(dal, process.env, {}, now);
}
