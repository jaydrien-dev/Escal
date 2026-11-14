import type { Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { CHECKIN_REPEAT_DAYS, MAX_CHASES_PER_RUN, MAX_SUPPLIER_CHASES, REGULAR_QUIET_BUSINESS_DAYS, REORDER_MIN_ORDERS, SUPPLIER_CHASE_BUSINESS_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { LOST } from './clients.ts';
import { businessDaysBetween } from './followup.ts';
import { prepareCheckIn, prepareSupplierChase } from './session.ts';

// Chasing (founder, 14 Nov 2026): whatever waits on someone else gets a nudge prepared, for one tap. Quotes met by silence (chat/followup.ts) and late payments (chat/chain.ts)
// were already chased this way; this adds a supplier who has not answered an order, and a regular client who has gone quiet. Every nudge is a preview in the chat of the client
// it is about, in fixed wording, and shows up in Today's plan with the rest: "Do it" is still the approval and nothing here sends. Email is the only channel the platform has.
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const DAY = 86_400_000;
interface Aud { action: string; entity: string; at: Date | string; after: { approval?: string } | null }

/** The days (as day numbers) on which each client's quotes were approved: "orders", one per day. Only what the platform recorded. */
export async function orderDays(dal: TenantDal): Promise<Map<string, number[]>> {
  const owner = new Map((await dal.find<{ id: string; client_id: string }>('quotes', { status: 'approved' })).map((q) => [`quote:${q.id}`, q.client_id]));
  const when = new Map<string, Set<number>>();
  for (const ap of await dal.find<{ decided_at: Date | string | null; proposal: { source?: { ref?: string } } | null }>('approvals', { status: 'approved' })) {
    const c = owner.get(ap.proposal?.source?.ref ?? '');
    if (c && ap.decided_at) when.set(c, (when.get(c) ?? new Set()).add(Math.floor(+new Date(ap.decided_at) / DAY)));
  }
  return new Map([...when].map(([c, s]) => [c, [...s].sort((x, y) => x - y)]));
}

/** The middle of the gaps between orders, in days (the usual time between orders), or null with fewer than two orders. */
export function usualGapDays(days: number[]): number | null {
  const gaps = days.slice(1).map((t, i) => t - days[i]).sort((x, y) => x - y);
  if (!gaps.length) return null;
  return gaps.length % 2 ? gaps[(gaps.length - 1) / 2] : (gaps[gaps.length / 2 - 1] + gaps[gaps.length / 2]) / 2;
}

async function pendingApproval(dal: TenantDal, id: string | undefined): Promise<boolean> {
  if (!id) return false;
  const s = (await dal.find<{ status: string }>('approvals', { id }))[0]?.status;
  return s === 'pending' || s === 'escalated';
}

// A supplier order that was approved and has had no answer: not paid, no mail from the supplier since, the last reminder (if any) old enough and not still waiting.
export async function chaseSuppliers(a: Actor, now: Date, room = MAX_CHASES_PER_RUN): Promise<number> {
  const orders = (await a.dal.find<{ id: string; supplier_id: string; status: string; approved_at: Date | string | null }>('supplier_orders')).filter((o) => (o.status === 'approved' || o.status === 'sent') && o.approved_at);
  if (!orders.length) return 0;
  const audit = (await a.dal.find<Aud>('audit_log')).filter((e) => e.action === 'chase.supplier_prepared');
  const people = new Map((await a.dal.find<{ id: string; email: string | null }>('counterparties', { type: 'supplier' })).map((s) => [s.id, s.email?.toLowerCase() ?? null]));
  const mail = await a.dal.find<{ sender: string | null; sent_at: Date | string }>('mail_messages');
  let n = 0;
  for (const o of orders) {
    if (n >= room) break;
    const since = new Date(o.approved_at!), email = people.get(o.supplier_id);
    const mine = audit.filter((e) => e.entity === `supplier_order:${o.id}`).sort((x, y) => +new Date(y.at) - +new Date(x.at));
    if (mine.length >= MAX_SUPPLIER_CHASES || businessDaysBetween(mine[0] ? new Date(mine[0].at) : since, now) < SUPPLIER_CHASE_BUSINESS_DAYS) continue;
    if (email && mail.some((m) => m.sender?.toLowerCase().includes(email) && +new Date(m.sent_at) > +since)) continue; // they have written since: not silence
    if (await pendingApproval(a.dal, mine[0]?.after?.approval)) continue;
    if (await prepareSupplierChase(a, o.id)) n++;
  }
  return n;
}

// A regular client (ordered at least REORDER_MIN_ORDERS times) with nothing said in their chat for a good while. At most one check-in per CHECKIN_REPEAT_DAYS, and none while a quote
// for them is being made or an earlier one still waits. The platform does not guess why they are quiet: it asks.
export async function checkInRegulars(a: Actor, now: Date, room = MAX_CHASES_PER_RUN): Promise<number> {
  const days = await orderDays(a.dal);
  const regulars = [...days].filter(([, d]) => d.length >= REORDER_MIN_ORDERS);
  if (!regulars.length) return 0;
  const clients = new Map((await a.dal.find<{ id: string; stage: string | null }>('counterparties', { type: 'client' })).map((c) => [c.id, c]));
  const threads = await a.dal.find<{ id: string; client_id: string | null; created_at: Date | string }>('chat_threads');
  const active = new Map((await a.dal.threadActivity()).map((x) => [x.thread_id, new Date(x.last)]));
  const lastSaid = (th: { id: string; created_at: Date | string }) => active.get(th.id) ?? new Date(th.created_at); // a chat with no message yet counts from when it was opened
  const busy = new Set((await a.dal.find<{ client_id: string; status: string }>('quotes')).filter((q) => q.status === 'draft' || q.status === 'pending_approval').map((q) => q.client_id));
  const audit = (await a.dal.find<Aud>('audit_log')).filter((e) => e.action === 'chase.checkin_prepared' || e.action === 'repeat.prepared');
  let n = 0;
  for (const [id, d] of regulars) {
    if (n >= room) break;
    const c = clients.get(id), th = threads.find((x) => x.client_id === id), last = th && lastSaid(th);
    if (!c || c.stage === LOST || !th || !last || busy.has(id)) continue;
    if (businessDaysBetween(last, now) < REGULAR_QUIET_BUSINESS_DAYS) continue;
    const mine = audit.filter((e) => e.entity === `counterparty:${id}`).sort((x, y) => +new Date(y.at) - +new Date(x.at));
    if (mine[0] && now.getTime() - +new Date(mine[0].at) < CHECKIN_REPEAT_DAYS * DAY) continue; // asked (or a repeat was prepared) recently
    if (await pendingApproval(a.dal, mine[0]?.after?.approval)) continue;
    await prepareCheckIn(a, th.id, new Date(d[d.length - 1] * DAY).toISOString().slice(0, 10));
    n++;
  }
  return n;
}

// Everything to chase, once. The big red button stops it. Returns how many previews it prepared.
export async function sweepChases(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal)) return 0;
  const a = system(dal);
  const first = await chaseSuppliers(a, now);
  return first + await checkInRegulars(a, now, MAX_CHASES_PER_RUN - first);
}
const lastRun = new Map<string, number>();
export async function sweepChasesOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepChases(dal, now);
}
