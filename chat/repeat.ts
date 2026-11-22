import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { resolveAlert } from '../agents/loops.ts';
import { appendAudit } from '../audit/audit.ts';
import { REORDER_MIN_ORDERS, REORDER_STOP_AFTER_GAPS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { orderDays, usualGapDays } from './chase.ts';
import { canSeeClient, getClient, LOST } from './clients.ts';
import { prepareRepeat } from './session.ts';

// Do it again (founder, 14 Nov 2026): the same order as last time, prepared as a PREVIEW when it falls due, so a regular client's next order is one tap.
//  - A rule a person sets ("repeat this every month") falls due on its day.
//  - With no rule, a regular client's own history decides: once they are as late as their usual gap (see agents/standing.ts, "reorders") the preview is prepared.
// Both go through "same as last time": the usual price rules, today's prices, the margin shown. Nothing is made final or sent here; "Do it" is still the approval, and the
// preview is a card in Today's plan like the rest. The platform has no stock figures, so "running low" is only ever read from how often the client orders.
export const REPEAT_EVERY: Record<string, number> = { week: 7, fortnight: 14, month: 30 };
const DAY = 86_400_000;
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const dayOf = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
/** The same day next month (a short month uses its last day: the 31st becomes the 28th, 29th or 30th), as YYYY-MM-DD. */
export function nextMonth(from: Date, day: number): string {
  const y = from.getUTCFullYear(), m = from.getUTCMonth() + 1, last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return dayOf(new Date(Date.UTC(y, m, Math.min(day, last))));
}
export interface RepeatRule { id: string; client_id: string; every_days: number; month_day: number | null; next_on: Date | string; status: 'active' | 'stopped'; created_by: string }

export async function activeRepeat(dal: TenantDal, clientId: string): Promise<RepeatRule | null> {
  return (await dal.find<RepeatRule>('repeat_rules', { client_id: clientId, status: 'active' })).at(-1) ?? null;
}

const post = (a: Actor, threadId: string, content: string) => a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content, label: null, agent: 'sales', thread_id: threadId, approval_id: null });
async function clientOf(a: Actor, threadId: string): Promise<string> {
  const th = (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId }))[0];
  if (!th?.client_id || !(await canSeeClient(a, th.client_id))) throw new AccountError('That conversation does not exist.');
  return th.client_id;
}

// "Repeat this every week / two weeks / month." Needs an earlier quote to repeat. A new rule replaces the old one.
export async function setRepeat(a: Actor, threadId: string, every: string, now = new Date()): Promise<void> {
  const days = REPEAT_EVERY[every];
  if (!days) throw new AccountError('Choose every week, every two weeks or every month.');
  const clientId = await clientOf(a, threadId), client = await getClient(a, clientId);
  if (!(await a.dal.find<{ status: string }>('quotes', { client_id: clientId })).some((q) => q.status !== 'rejected')) throw new AccountError('There is no earlier quote for this client to repeat. Make the first one, then set this.');
  for (const r of await a.dal.find<RepeatRule>('repeat_rules', { client_id: clientId, status: 'active' })) await a.dal.update('repeat_rules', { status: 'stopped' }, { id: r.id });
  const monthDay = every === 'month' ? now.getUTCDate() : null; // "every month" is the same day of each month
  const next = monthDay ? nextMonth(now, monthDay) : dayOf(new Date(now.getTime() + days * DAY)), id = randomUUID();
  await a.dal.insert('repeat_rules', { id, client_id: clientId, every_days: days, month_day: monthDay, next_on: next, status: 'active', created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'repeat.set', entity: `counterparty:${clientId}`, after: { every_days: days, month_day: monthDay, next_on: next } });
  await post(a, threadId, `Done. ${monthDay ? `On day ${monthDay} of every month` : `Every ${days} days`} I will prepare the same order as last time for ${client.name}, as a preview. The first is on ${next}. Nothing happens until you press "Do it", and you can stop this any time.`);
}

export async function stopRepeat(a: Actor, threadId: string): Promise<void> {
  const clientId = await clientOf(a, threadId);
  const rules = await a.dal.find<RepeatRule>('repeat_rules', { client_id: clientId, status: 'active' });
  for (const r of rules) await a.dal.update('repeat_rules', { status: 'stopped' }, { id: r.id });
  if (rules.length) await appendAudit(a.dal, { actor: a.profileId, action: 'repeat.stopped', entity: `counterparty:${clientId}` });
  await post(a, threadId, 'Stopped. I will not prepare repeat orders for this client any more.');
}

// Prepares the repeat preview in the client's chat. Returns the approval it made, or null when the chat only got a plain note (a price changed, nothing to repeat).
async function prepareFor(a: Actor, clientId: string, now: Date): Promise<{ thread: string; approval: string | null } | null> {
  const th = (await a.dal.find<{ id: string }>('chat_threads', { client_id: clientId }))[0];
  if (!th) return null;
  const last = async () => (await a.dal.find<{ seq: number | string; approval_id: string | null; label?: string | null }>('chat_messages', { thread_id: th.id })).filter((m) => m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
  const before = await last();
  await prepareRepeat(a, th.id, now);
  const after = await last();
  return { thread: th.id, approval: after && after.seq !== before?.seq ? after.approval_id : null };
}

export async function sweepRepeats(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal)) return 0;
  const a = system(dal), today = dayOf(now);
  const clients = new Map((await dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' })).map((c) => [c.id, c]));
  const busy = new Set((await dal.find<{ client_id: string; status: string }>('quotes')).filter((q) => q.status === 'draft' || q.status === 'pending_approval').map((q) => q.client_id));
  let n = 0;
  // 1. the rules a person set
  const rules = await dal.find<RepeatRule>('repeat_rules', { status: 'active' });
  for (const r of rules) {
    const c = clients.get(r.client_id);
    if (!c || c.stage === LOST) { await dal.update('repeat_rules', { status: 'stopped' }, { id: r.id }); await appendAudit(dal, { actor: 'agent:sales', action: 'repeat.stopped', entity: `counterparty:${r.client_id}`, after: { why: 'the client is Lost' } }); continue; }
    if (dayOf(r.next_on) > today || busy.has(r.client_id)) continue; // not yet, or a quote for them is already being made: try again later
    const made = await prepareFor(a, r.client_id, now);
    await dal.update('repeat_rules', { next_on: r.month_day ? nextMonth(now, r.month_day) : dayOf(new Date(now.getTime() + r.every_days * DAY)) }, { id: r.id });
    await appendAudit(dal, { actor: 'agent:sales', action: 'repeat.prepared', entity: `counterparty:${r.client_id}`, after: { rule: r.id, approval: made?.approval ?? null } });
    if (made?.approval) n++;
  }
  // 2. a regular client who is due by their own pattern (and has no rule)
  const ruled = new Set(rules.map((r) => r.client_id));
  const said = (await dal.find<{ action: string; entity: string; after: { last_order?: number } | null }>('audit_log')).filter((e) => e.action === 'repeat.prepared');
  const today0 = Math.floor(now.getTime() / DAY);
  for (const [id, days] of await orderDays(dal)) {
    const c = clients.get(id), last = days[days.length - 1], usual = usualGapDays(days);
    if (!c || c.stage === LOST || ruled.has(id) || busy.has(id) || days.length < REORDER_MIN_ORDERS || !usual || usual < 1) continue;
    const since = today0 - last;
    if (since < usual || since > usual * REORDER_STOP_AFTER_GAPS) continue;
    if (said.some((e) => e.entity === `counterparty:${id}` && e.after?.last_order === last)) continue; // already prepared for this order
    const made = await prepareFor(a, id, now);
    await appendAudit(dal, { actor: 'agent:sales', action: 'repeat.prepared', entity: `counterparty:${id}`, after: { last_order: last, approval: made?.approval ?? null } });
    if (made?.approval) {
      n++;
      // the Inbox alert "usually reorders" has done its job: the preview is the next step
      for (const al of await dal.find<{ id: string; key: string; status: string }>('loop_alerts', { loop: 'reorders', status: 'open' })) if (al.key.startsWith(`reorder:${id}:`)) await resolveAlert(a, al.id, 'done', now).catch(() => undefined);
    }
  }
  return n;
}
const lastRun = new Map<string, number>();
export async function sweepRepeatsOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepRepeats(dal, now);
}
