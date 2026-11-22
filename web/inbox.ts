import type { ApprovalRow } from '../approvals/approvals.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { JEV_CONFIG } from '../decisions/jev.ts';

// Money at risk (proposed rule, to be confirmed): the change in margin shown on the card, else the
// change in price, else nothing. Items with no amount sort last.
const PRICE_AFTER = ['confirmed_price', 'price', 'value'];
const PRICE_BEFORE = ['quote_price', 'price', 'value'];
const num = (o: unknown, keys: string[]) => {
  for (const k of keys) { const v = (o as Record<string, unknown> | null)?.[k]; if (typeof v === 'number') return v; }
};

export function moneyAtRisk(ap: Pick<ApprovalRow, 'proposal'>): number | null {
  const { before, after } = ap.proposal;
  const margin = [num(before, ['margin']), num(after, ['margin'])];
  if (margin[0] !== undefined && margin[1] !== undefined) return Math.abs(margin[1] - margin[0]);
  const price = [num(before, PRICE_BEFORE), num(after, PRICE_AFTER)];
  return price[0] !== undefined && price[1] !== undefined ? Math.abs(price[1] - price[0]) : null;
}

// One summary line: the first sentence of the plain-English change.
export const summaryLine = (change: string) => (change.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? change).trim();

// One tap for many (the laziness rule): a plain record change with no money, nothing sent to anyone, and Jev confident.
// Everything else stays one by one. The server checks this again for each item; the page only offers the button.
const BULK_STEPS = ['file_document', 'client_import', 'price_book_update', 'confirmation_compare', 'check_fields']; // plain record changes and checks
export const bulkSafe = (ap: ApprovalRow) => ap.kind === 'change' && BULK_STEPS.includes(ap.step) && moneyAtRisk(ap) === null
  && !JSON.stringify(ap.proposal.after ?? '').includes('currency') && confidenceBand(ap.proposal.confidence.score) === 'high';

// "While you were away": counts of things the platform itself recorded in the last day. Nothing here is estimated.
const AWAY: [string, string][] = [['mailbox.message_ingested', 'inbox.away.mail'], ['memory.auto_accepted', 'inbox.away.memory'], ['quote.drafted', 'inbox.away.quotes']];
export async function awayLines(dal: TenantDal, now = new Date()): Promise<{ key: string; n: number }[]> {
  const got = await dal.countActions(AWAY.map(([a]) => a), new Date(now.getTime() - 24 * 3_600_000));
  return AWAY.filter(([a]) => got[a]).map(([a, key]) => ({ key, n: got[a] }));
}

// The one thing an admin does next to get going (laziness: the app leads, so nobody hunts through Settings). Where each step is done.
const NEXT_AT: Record<string, string> = { mailbox: '/organisation/settings', invites: '/organisation' };
export function nextStep(steps: { step: string; done: boolean }[]): { step: string; at: string; done: number; of: number } | undefined {
  const todo = steps.find((s) => !s.done && NEXT_AT[s.step]);
  return todo && { step: todo.step, at: NEXT_AT[todo.step], done: steps.filter((s) => s.done).length, of: steps.length };
}

export const agentKey = (createdBy: string) => createdBy.startsWith('agent:') ? createdBy.slice(6) : null;

export interface Group { key: string; items: ApprovalRow[]; risk: number | null; deadline: number }

// Similar = same producer and step. Biggest money first, then the nearest deadline.
export function groupInbox(rows: ApprovalRow[]): Group[] {
  const by = new Map<string, Group>();
  for (const r of rows) {
    const key = [r.created_by, r.step].join('|');
    const g = by.get(key) ?? { key, items: [], risk: null, deadline: Infinity };
    g.items.push(r);
    const risk = moneyAtRisk(r);
    if (risk !== null && (g.risk === null || risk > g.risk)) g.risk = risk;
    g.deadline = Math.min(g.deadline, new Date(r.deadline).getTime());
    by.set(key, g);
  }
  const groups = [...by.values()];
  for (const g of groups) g.items.sort((a, b) => (moneyAtRisk(b) ?? -1) - (moneyAtRisk(a) ?? -1) || +new Date(a.deadline) - +new Date(b.deadline));
  return groups.sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1) || a.deadline - b.deadline || a.key.localeCompare(b.key));
}

// 'pending' until a score exists. The line between the two bands is the Jev threshold.
export function confidenceBand(score: number | 'pending'): 'high' | 'low' | 'pending' {
  const th = JEV_CONFIG.confidenceThreshold;
  return score === 'pending' || th === null ? 'pending' : score >= th ? 'high' : 'low';
}

// The first days after mail starts arriving: what the platform has already done, so a new admin sees the point of it at once. Counted from records.
export async function foundSoFar(dal: TenantDal, now = new Date()): Promise<{ mail: number; clients: number; prices: number } | null> {
  const DAY = 86_400_000, key = 'mailbox.message_ingested';
  const recent = (await dal.countActions([key], new Date(now.getTime() - 3 * DAY)))[key] ?? 0, month = (await dal.countActions([key], new Date(now.getTime() - 30 * DAY)))[key] ?? 0;
  if (!recent || month !== recent) return null; // only while mail is new: none older than three days
  const clients = (await dal.countActions(['client.opened_from_email'], new Date(now.getTime() - 3 * DAY)))['client.opened_from_email'] ?? 0;
  const prices = (await dal.find<{ status: string }>('approvals', { step: 'price_book_update' })).filter((x) => x.status === 'pending').length;
  return { mail: recent, clients, prices };
}

// What got handled since a moment, counted from what the platform recorded (team level, never per person): decisions, alerts closed, stage moves, messages sent.
const HANDLED = ['approval.approved', 'approval.rejected', 'approval.edited', 'memory.approved', 'memory.rejected', 'loop.alert_done', 'loop.alert_dismissed', 'client.stage_changed', 'client.message_sent'];
export async function handledSince(dal: TenantDal, since: Date): Promise<number> {
  return Object.values(await dal.countActions(HANDLED, since)).reduce((s, n) => s + n, 0);
}
