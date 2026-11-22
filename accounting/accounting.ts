import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled } from '../config/flags.ts';

// The accounting helper's records (founder, 17 Nov 2026). Deadlines come first: what is due, to whom, when, each with a source (a record the helper read, or the person's own words). Money records are payments seen in
// the payment service (read only), costs and bills. Nothing here pays, files or moves money, and nothing invents a figure or a date: a tax or legal date is only ever from a source or a person.
export const DEADLINE_KINDS = ['tax', 'licence', 'bill', 'utility', 'subscription', 'payment', 'other'] as const;
export const MONEY_KINDS = ['payment_in', 'refund', 'payout', 'fee', 'cost', 'bill'] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];
export type MoneyKind = (typeof MONEY_KINDS)[number];
export interface Deadline { id: string; title: string; kind: DeadlineKind; due_on: Date | string; owed_to: string | null; amount_minor: string | number | null; currency: string | null; source: string; status: 'open' | 'done' | 'dismissed'; decided_by: string | null; decided_at: Date | string | null; note: string | null; created_by: string; created_at: Date | string }
export interface MoneyRecord { id: string; kind: MoneyKind; amount_minor: string | number; currency: string; occurred_on: Date | string; party: string | null; note: string | null; source: string; ext_id: string | null; created_by: string }

export const OFF = 'Accounting is switched off. An admin can switch it on in Settings.';
export const accountingOn = (a: Actor) => isEnabled(a.dal, 'accounting');

export const ymd = (v: Date | string): string => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
export function validDay(s: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s; }
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND']); // ponytail: the usual zero-decimal currencies; any other is read as two decimals
// Amounts are kept in minor units (cents). A number is read in major units; nothing is guessed about the currency.
export function toMinor(amount: unknown, currency: string): number {
  const n = typeof amount === 'number' ? amount : Number.NaN;
  if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new AccountError('The amount must be a number, zero or more.');
  return Math.round(n * (ZERO_DECIMAL.has(currency) ? 1 : 100));
}
export const fromMinor = (minor: string | number, currency: string) => (Number(minor) / (ZERO_DECIMAL.has(currency) ? 1 : 100)).toFixed(ZERO_DECIMAL.has(currency) ? 0 : 2);

export async function addDeadline(a: Actor, o: { title: string; kind: string; dueOn: string; owedTo?: string; amount?: number; currency?: string; source: string; by: string }): Promise<string> {
  if (!o.title.trim()) throw new AccountError('A deadline needs a title.');
  if (!(DEADLINE_KINDS as readonly string[]).includes(o.kind)) throw new AccountError(`The kind must be one of: ${DEADLINE_KINDS.join(', ')}.`);
  if (!validDay(o.dueOn)) throw new AccountError('The due date must be a real date, written YYYY-MM-DD.');
  if (!o.source) throw new AccountError('A deadline needs a source: the record it was read from, or the person\'s own words.');
  const currency = o.currency?.trim().toUpperCase() || null;
  if (o.amount !== undefined && !/^[A-Z]{3}$/.test(currency ?? '')) throw new AccountError('An amount needs its currency (three letters, for example MYR).');
  const dup = (await a.dal.find<Deadline>('deadlines', { status: 'open' })).find((d) => d.title.toLowerCase() === o.title.trim().toLowerCase() && ymd(d.due_on) === o.dueOn);
  if (dup) throw new AccountError('That deadline is already on the list.');
  const id = randomUUID();
  await a.dal.insert('deadlines', { id, title: o.title.trim().slice(0, 200), kind: o.kind, due_on: o.dueOn, owed_to: o.owedTo?.trim().slice(0, 200) || null, amount_minor: o.amount === undefined ? null : toMinor(o.amount, currency!), currency: o.amount === undefined ? null : currency, source: o.source, created_by: o.by });
  await appendAudit(a.dal, { actor: o.by, action: 'deadline.added', entity: `deadline:${id}`, after: { kind: o.kind, due_on: o.dueOn }, source: o.source });
  return id;
}

export const listDeadlines = async (a: Actor, status: 'open' | 'done' | 'dismissed' = 'open') =>
  (await a.dal.find<Deadline>('deadlines', { status })).sort((x, y) => ymd(x.due_on).localeCompare(ymd(y.due_on)) || x.title.localeCompare(y.title));

// Done is the person's word, never the platform's: it cannot see a filing or a payment made outside the payment service. The person's words are kept as the source.
export async function closeDeadline(a: Actor, id: string, to: 'done' | 'dismissed', by: string, source: string, note?: string): Promise<void> {
  const [d] = await a.dal.find<Deadline>('deadlines', { id });
  if (!d) throw new AccountError('No deadline has that id.');
  if (d.status !== 'open') throw new AccountError(`That deadline is already ${d.status}.`);
  if (!(await a.dal.update('deadlines', { status: to, decided_by: by, decided_at: new Date().toISOString(), note: note?.slice(0, 300) ?? null }, { id, status: 'open' }))) throw new AccountError('That deadline changed meanwhile; look again.');
  await appendAudit(a.dal, { actor: by, action: `deadline.${to}`, entity: `deadline:${id}`, before: { status: 'open' }, after: { status: to }, source });
}

export async function addMoney(a: Actor, o: { kind: string; amount?: number; amountMinor?: number; currency: string; occurredOn: string; party?: string; note?: string; source: string; extId?: string; by: string }): Promise<string | null> {
  if (!(MONEY_KINDS as readonly string[]).includes(o.kind)) throw new AccountError(`The kind must be one of: ${MONEY_KINDS.join(', ')}.`);
  const currency = o.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new AccountError('A currency is three letters, for example MYR.');
  if (!validDay(o.occurredOn)) throw new AccountError('The date must be a real date, written YYYY-MM-DD.');
  if (!o.source) throw new AccountError('A money record needs a source.');
  if (o.extId && (await a.dal.find('money_records', { ext_id: o.extId })).length) return null; // the same outside record is never counted twice
  const id = randomUUID();
  await a.dal.insert('money_records', { id, kind: o.kind, amount_minor: o.amountMinor ?? toMinor(o.amount, currency), currency, occurred_on: o.occurredOn, party: o.party?.trim().slice(0, 200) || null, note: o.note?.trim().slice(0, 300) || null, source: o.source, ext_id: o.extId ?? null, created_by: o.by });
  return id;
}

export interface MoneyView { days: number; totals: Record<string, { in: number; out: number }>; records: MoneyRecord[]; open: Deadline[]; overdue: Deadline[]; soon: Deadline[] }
const IN: readonly MoneyKind[] = ['payment_in'];
// Money in is payments; money out is refunds, fees, costs and bills. A payout moves money to the bank: it is neither, so it is not counted. Only records, never an estimate.
export async function moneyView(a: Actor, days = 30, now = new Date(), soonDays = 7): Promise<MoneyView> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const records = (await a.dal.find<MoneyRecord>('money_records')).filter((r) => ymd(r.occurred_on) >= since).sort((x, y) => ymd(y.occurred_on).localeCompare(ymd(x.occurred_on)));
  const totals: MoneyView['totals'] = {};
  for (const r of records) {
    if (r.kind === 'payout') continue;
    const t = (totals[r.currency] ??= { in: 0, out: 0 });
    if (IN.includes(r.kind)) t.in += Number(r.amount_minor); else t.out += Number(r.amount_minor);
  }
  const open = await listDeadlines(a), today = now.toISOString().slice(0, 10), until = new Date(now.getTime() + soonDays * 86_400_000).toISOString().slice(0, 10);
  return { days, totals, records, open, overdue: open.filter((d) => ymd(d.due_on) < today), soon: open.filter((d) => ymd(d.due_on) >= today && ymd(d.due_on) <= until) };
}
