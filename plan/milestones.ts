import type { Actor } from '../accounts/accounts.ts';

// Milestones (founder, 17 Nov 2026): where the business has got to while it runs. Each one is read from the audit log (something a person approved or said), with the day it happened; the platform
// never claims one without a record. "Payment" is the team's word, as everywhere. Counts are of different clients, so one client buying again is not a second client.
export const MILESTONES = ['first_client', 'first_offer', 'first_sent', 'first_payment', 'offers_3', 'offers_10'] as const;
export type MilestoneId = (typeof MILESTONES)[number];
export interface Milestone { id: MilestoneId; at: string | null }
interface Row { action: string; entity: string; after: { status?: string } | null; at: Date | string }

export async function milestones(a: Actor): Promise<Milestone[]> {
  const rows = (await a.dal.find<Row>('audit_log')).sort((x, y) => +new Date(x.at) - +new Date(y.at));
  const first = (f: (r: Row) => boolean) => { const r = rows.find(f); return r ? new Date(r.at).toISOString() : null; };
  const clientOf = new Map((await a.dal.find<{ id: string; client_id: string }>('quotes')).map((q) => [`quote:${q.id}`, q.client_id]));
  const offered = new Set<string>(), nth: Record<number, string> = {};
  for (const r of rows) {
    const c = r.action === 'quote.approved' ? clientOf.get(r.entity) : undefined;
    if (c && !offered.has(c)) { offered.add(c); nth[offered.size] = new Date(r.at).toISOString(); }
  }
  return [
    { id: 'first_client', at: first((r) => ['client.created', 'client.opened_from_email', 'client.opened_by_helper'].includes(r.action)) },
    { id: 'first_offer', at: first((r) => r.action === 'quote.approved') },
    { id: 'first_sent', at: first((r) => r.action === 'client.message_sent') },
    { id: 'first_payment', at: first((r) => r.action === 'payment.marked' && r.after?.status !== 'not_received') },
    { id: 'offers_3', at: nth[3] ?? null },
    { id: 'offers_10', at: nth[10] ?? null },
  ];
}
