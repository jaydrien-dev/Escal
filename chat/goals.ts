import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { raiseAlert } from '../agents/loops.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { LOST, stageList } from './clients.ts';
import { businessDaysBetween } from './followup.ts';

// Goals (founder, 13 Nov 2026): a few targets an admin sets, such as "no client waits more than 2 business days for a reply" or "no open quote below a 12% margin".
// Each is measured from the records, by plain code (never a model), and shown with who is over the line. No target has a default: the number is the admin's.
// When a goal slips, one alert a week says so. A goal never acts on its own; it points at the work.
export const GOAL_KINDS = ['reply_within_days', 'quote_within_days', 'min_margin', 'collect_within_days'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export interface GoalRow { id: string; kind: GoalKind; target: string | number; active: boolean; created_by: string; created_at: Date | string }
export interface GoalStatus { goal: GoalRow; target: number; ok: boolean; offenders: string[] }
const DAY = 86_400_000;

export async function addGoal(a: Actor, kind: string, target: number): Promise<void> {
  await requireAdmin(a);
  if (!(GOAL_KINDS as readonly string[]).includes(kind)) throw new AccountError('Choose a goal from the list.');
  if (!Number.isFinite(target) || target <= 0) throw new AccountError('Enter a number above zero.');
  const stored = kind === 'min_margin' ? target / 100 : target; // a margin is typed as a percent and kept as a share of cost
  if (kind === 'min_margin' ? target > 1000 : target > 365) throw new AccountError('That number is too large.');
  if ((await a.dal.find<GoalRow>('goals')).some((g) => g.active && g.kind === kind)) throw new AccountError('There is already a goal like that. Remove it first to change the number.');
  const id = crypto.randomUUID();
  await a.dal.insert('goals', { id, kind, target: stored, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'goal.added', entity: `goal:${id}`, after: { kind, target: stored } });
}
export async function removeGoal(a: Actor, id: string): Promise<void> {
  await requireAdmin(a);
  if (!(await a.dal.update('goals', { active: false }, { id, active: true }))) throw new AccountError('That goal does not exist.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'goal.removed', entity: `goal:${id}` });
}

// Clients still in play (not at the last stage, not Lost), with their chat.
async function live(dal: TenantDal) {
  const stages = await stageList({ dal } as Actor), last = stages[stages.length - 1];
  const threads = await dal.find<{ id: string; client_id: string | null }>('chat_threads');
  return (await dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' }))
    .filter((c) => (c.stage ?? stages[0]) !== last && c.stage !== LOST).map((c) => ({ ...c, stage: c.stage ?? stages[0], thread: threads.find((t) => t.client_id === c.id)?.id, first: stages[0] }));
}

const measure: Record<GoalKind, (dal: TenantDal, target: number, now: Date) => Promise<string[]>> = {
  // a client whose last word in the chat is their own email, with no answer for more than N business days
  async reply_within_days(dal, n, now) {
    const out: string[] = [];
    for (const c of await live(dal)) {
      if (!c.thread) continue;
      const m = (await dal.find<{ role: string; author: string | null; content: string; seq: string | number; created_at: Date | string; label?: string | null }>('chat_messages', { thread_id: c.thread })).filter((m) => m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
      if (m && m.role === 'user' && m.author === null && m.content.startsWith('New email from') && businessDaysBetween(new Date(m.created_at), now) > n) out.push(c.name);
    }
    return out;
  },
  // a client at the first stage with no quote, who has been waiting longer than N days
  async quote_within_days(dal, n, now) {
    const quoted = new Set((await dal.find<{ client_id: string; status: string }>('quotes')).filter((q) => q.status !== 'rejected').map((q) => q.client_id));
    const born = new Map((await dal.find<{ entity: string; at: Date | string }>('audit_log', { action: 'client.created' })).map((e) => [e.entity.slice(e.entity.indexOf(':') + 1), new Date(e.at).getTime()]));
    return (await live(dal)).filter((c) => c.stage === c.first && !quoted.has(c.id) && (born.has(c.id) ? now.getTime() - born.get(c.id)! > n * DAY : false)).map((c) => c.name);
  },
  // a quote still open (waiting or approved) whose margin is under the target
  async min_margin(dal, share) {
    const names = new Map((await dal.find<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
    return (await dal.find<{ client_id: string; status: string; margin: string | number | null }>('quotes')).filter((q) => (q.status === 'pending_approval' || q.status === 'approved') && q.margin !== null && Number(q.margin) < share).map((q) => `${names.get(q.client_id) ?? 'A client'} (${(Number(q.margin) * 100).toFixed(1)}%)`);
  },
  // a client confirmed more than N days ago who has not been marked Paid
  async collect_within_days(dal, n, now) {
    const stages = await stageList({ dal } as Actor), from = stages.indexOf('Confirmed'), to = stages.indexOf('Paid');
    if (from < 0 || to <= from) return [];
    const since = new Map<string, number>();
    for (const e of (await dal.find<{ entity: string; at: Date | string; after: { stage?: string } | null }>('audit_log', { action: 'client.stage_changed' })).sort((x, y) => +new Date(x.at) - +new Date(y.at))) if (e.after?.stage === 'Confirmed') since.set(e.entity.slice(e.entity.indexOf(':') + 1), new Date(e.at).getTime());
    return (await dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' })).filter((c) => { const i = stages.indexOf(c.stage ?? stages[0]); return i >= from && i < to && since.has(c.id) && now.getTime() - since.get(c.id)! > n * DAY; }).map((c) => c.name);
  },
};

export async function goalStatuses(a: Actor | { dal: TenantDal }, now = new Date()): Promise<GoalStatus[]> {
  const out: GoalStatus[] = [];
  for (const g of (await a.dal.find<GoalRow>('goals', { active: true })).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at))) {
    const offenders = await measure[g.kind](a.dal, Number(g.target), now);
    out.push({ goal: g, target: Number(g.target), ok: offenders.length === 0, offenders });
  }
  return out;
}

const week = (d: Date) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return `${t.getUTCFullYear()}-w${Math.ceil(((+t - +y0) / DAY + 1) / 7)}`; };
const LABEL: Record<GoalKind, (n: number) => string> = {
  reply_within_days: (n) => `Reply to every client email within ${n} business day${n === 1 ? '' : 's'}`,
  quote_within_days: (n) => `Quote every new client within ${n} day${n === 1 ? '' : 's'}`,
  min_margin: (n) => `No open quote below a ${+(n * 100).toFixed(1)}% margin`,
  collect_within_days: (n) => `Collect payment within ${n} day${n === 1 ? '' : 's'} of confirming`,
};
export const goalLabel = (kind: GoalKind, target: number) => LABEL[kind](target);

// For the sweep: a goal that is off track raises one alert a week, with who is over the line. The big red button stops it.
const last = new Map<string, number>();
export async function sweepGoals(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal) || now.getTime() - (last.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  last.set(dal.tenantId, now.getTime());
  let n = 0;
  for (const s of await goalStatuses({ dal }, now)) {
    if (s.ok) continue;
    const id = await raiseAlert(dal, { id: 'goals', agent: 'admin' }, { key: `goal:${s.goal.id}:${week(now)}`, source: `goal:${s.goal.id}`, link: '/settings', lane: 'work',
      summary: `Goal off track: ${goalLabel(s.goal.kind, s.target)}`, reason: `${s.offenders.length} ${s.offenders.length === 1 ? 'is' : 'are'} over the line: ${s.offenders.slice(0, 5).join(', ')}${s.offenders.length > 5 ? ' and more' : ''}.` });
    if (id) n++;
  }
  return n;
}
