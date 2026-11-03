import type { ApprovalRow } from '../approvals/approvals.ts';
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

export const agentKey = (createdBy: string) => createdBy.startsWith('agent:') ? createdBy.slice(6) : null;

export interface Group { key: string; items: ApprovalRow[]; risk: number | null; deadline: number }

// Similar = same producer, workflow and step. Biggest money first, then the nearest deadline.
export function groupInbox(rows: ApprovalRow[]): Group[] {
  const by = new Map<string, Group>();
  for (const r of rows) {
    const key = [r.created_by, r.workflow_id, r.step].join('|');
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
