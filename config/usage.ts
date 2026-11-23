import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAudit } from '../audit/audit.ts';
import { DAILY_AUTOMATIC_MODEL_CALLS, DAILY_COMPUTER_MINUTES } from '../config/asks.ts';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// What automatic work costs, in plain sight, and a ceiling so it can never run away (lessons from customer reviews of a competitor,
// 6 Nov 2026). Model calls made by real and beside-the-people runs are counted per day. Calls on runs that stopped are listed
// separately, so work that failed is never mixed in with work that delivered.
export interface Usage { calls: number; stopped: number; limit: number; paused: boolean; minutes: number; minutesLimit: number }

const today = (d: Date) => d.toISOString().slice(0, 10);

export async function dailyLimit(dal: TenantDal): Promise<number> {
  const [org] = await dal.find<{ settings: { daily_model_calls?: number } | null }>('organisations');
  return org?.settings?.daily_model_calls ?? DAILY_AUTOMATIC_MODEL_CALLS;
}

export async function usageToday(dal: TenantDal, now = new Date()): Promise<Usage> {
  const tasks = (await dal.find<{ status: string; model_calls: number; created_at: Date | string }>('agent_tasks')).filter((t) => today(new Date(t.created_at)) === today(now));
  // Mail read into a draft (a reply or a quote) is automatic work too: one model call each.
  const drafted = (await dal.find<{ action: string; at: Date | string; after: { calls?: number } | null }>('audit_log')).filter((e) => (e.action === 'client.reply_drafted' || e.action === 'client.quote_read' || e.action === 'chat.compacted' || e.action === 'operator.planned' || e.action === 'memory.interpreted' || e.action === 'meeting.minutes_made') && today(new Date(e.at)) === today(now)).reduce((n, e) => n + (e.after?.calls ?? 1), 0);
  // Jobs on portals (a helper's machine) drive the model too: they count against the same ceiling.
  const portal = (await dal.find<{ status: string; model_calls: number; created_at: Date | string }>('portal_runs')).filter((r) => today(new Date(r.created_at)) === today(now));
  const calls = tasks.reduce((n, t) => n + Number(t.model_calls), 0) + portal.reduce((n, r) => n + Number(r.model_calls), 0) + drafted;
  const limit = await dailyLimit(dal);
  return { minutes: await computerMinutesToday(dal, now), minutesLimit: await computerLimit(dal), calls, stopped: tasks.filter((t) => t.status === 'failed' || t.status === 'stopped').reduce((n, t) => n + Number(t.model_calls), 0) + portal.filter((r) => r.status === 'failed' || r.status === 'stopped').reduce((n, r) => n + Number(r.model_calls), 0), limit, paused: limit > 0 && calls >= limit };
}

type OrgSettings = { daily_model_calls?: number; daily_computer_minutes?: number; utc_offset_minutes?: number } | null;
const settingsOf = async (dal: TenantDal) => (await dal.find<{ settings: OrgSettings }>('organisations'))[0]?.settings ?? {};
export const computerLimit = async (dal: TenantDal) => (await settingsOf(dal)).daily_computer_minutes ?? DAILY_COMPUTER_MINUTES;
/** How a cap reads on screen: 0 is no cap. */
export const capLabel = (n: number) => (n > 0 ? String(n) : 'no limit');
/** Swarm limits (rounds of work, rounds of debate, tasks in a plan): none unless set. `swarm_rounds`, `swarm_debate`, `swarm_tasks` in the organisation settings; there is no screen for them yet. */
export async function swarmLimits(dal: TenantDal): Promise<{ rounds: number; debate: number; tasks: number }> {
  const s = (await settingsOf(dal)) as { swarm_rounds?: number; swarm_debate?: number; swarm_tasks?: number };
  const n = (v?: number) => (v && v > 0 ? v : Infinity);
  return { rounds: n(s.swarm_rounds), debate: n(s.swarm_debate), tasks: n(s.swarm_tasks) };
}
export const utcOffsetMinutes = async (dal: TenantDal) => (await settingsOf(dal)).utc_offset_minutes ?? 0;

// Machine time used today, in minutes: finished jobs by their recorded seconds, a job still running by the time since it began (a job ends by itself within 20 minutes).
export async function computerMinutesToday(dal: TenantDal, now = new Date()): Promise<number> {
  const rows = (await dal.find<{ sandbox_seconds: number | string; finished_at: Date | string | null; created_at: Date | string }>('portal_runs')).filter((r) => today(new Date(r.created_at)) === today(now));
  const secs = rows.reduce((n, r) => n + (r.finished_at ? Number(r.sandbox_seconds) : Math.min(1200, Math.max(Number(r.sandbox_seconds), (+now - +new Date(r.created_at)) / 1000))), 0);
  return Math.round(secs / 6) / 10;
}

// Spend in MONEY (founder-approved plan, 23 Nov 2026; before-launch 4 and 19). What the business's automatic work costs the platform today = recorded model calls and computer minutes times the rates the HOST sets
// (COST_PER_MODEL_CALL, COST_PER_COMPUTER_MINUTE, COST_CURRENCY). No rate is guessed: with none set the amount is unknown and a money limit cannot be set. A limit of 0 is none.
const rateOf = (k: string) => { const v = process.env[k]; const n = Number(v); return v && Number.isFinite(n) && n >= 0 ? n : null; };
export const costRates = () => ({ call: rateOf('COST_PER_MODEL_CALL'), minute: rateOf('COST_PER_COMPUTER_MINUTE'), currency: process.env.COST_CURRENCY?.trim() || null });
export async function spendToday(dal: TenantDal, now = new Date()): Promise<{ amount: number | null; currency: string | null }> {
  const r = costRates();
  if (r.call === null && r.minute === null) return { amount: null, currency: null };
  const u = await usageToday(dal, now);
  return { amount: Math.round((u.calls * (r.call ?? 0) + u.minutes * (r.minute ?? 0)) * 100) / 100, currency: r.currency };
}
export const moneyLimit = async (dal: TenantDal) => Number(((await settingsOf(dal)) as { daily_spend_money?: number }).daily_spend_money) || 0;
export async function setMoneyLimit(a: Actor, n: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isFinite(n) || n < 0) throw new AccountError('Enter an amount of 0 or more (0 means no limit).');
  const r = costRates();
  if (n > 0 && r.call === null && r.minute === null) throw new AccountError('The host has not said what a model call and a computer minute cost (COST_PER_MODEL_CALL, COST_PER_COMPUTER_MINUTE), so a limit in money cannot be worked out yet.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, daily_spend_money: n } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'settings.money_limit', entity: 'organisation:settings', after: { limit: n } });
}
/** True when today's cost in money has reached the limit (only ever with a limit set and rates known). Written down once a day. */
export async function overMoneyLimit(dal: TenantDal, now = new Date()): Promise<boolean> {
  const cap = await moneyLimit(dal);
  if (!cap) return false;
  const s = await spendToday(dal, now);
  if (s.amount === null || s.amount < cap) return false;
  if (!(await dal.find<{ at: Date | string }>('audit_log', { action: 'usage.money_limit_reached' })).some((e) => today(new Date(e.at)) === today(now))) await appendAudit(dal, { actor: 'system:usage', action: 'usage.money_limit_reached', entity: 'usage:money', after: { spent: s.amount, limit: cap, currency: s.currency } });
  return true;
}

// Called before a job on the helpers' machine starts. At the cap no machine is started, whatever the model ceiling says.
export async function mayUseComputer(dal: TenantDal, now = new Date()): Promise<boolean> {
  if (await overMoneyLimit(dal, now)) return false;
  const cap = await computerLimit(dal);
  return cap === 0 || (await computerMinutesToday(dal, now)) < cap;
}

export async function setComputerLimit(a: Actor, n: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new AccountError('Enter a whole number of minutes, or 0 for no limit.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, daily_computer_minutes: n } });
}

// The business's time zone as hours from UTC (for example 8 for Kuala Lumpur), kept as minutes. Used for "tomorrow morning" in the Inbox.
export async function setUtcOffset(a: Actor, hours: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isFinite(hours) || hours < -12 || hours > 14 || (hours * 60) % 15 !== 0) throw new AccountError('Enter the hours from UTC, between -12 and 14 (for example 8).');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, utc_offset_minutes: Math.round(hours * 60) } });
}

// Called before automatic work starts. At the limit nothing starts, and that is written down once a day.
/** With MODEL_GATE=1, true only when evals/approved-model.json names the model now in LLM_MODEL (written by npm run evals:approve after the suites pass). Off by default. */
export function modelApproved(): boolean {
  if (process.env.MODEL_GATE !== '1') return true;
  try { return (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'evals', 'approved-model.json'), 'utf8')) as { model?: string }).model === process.env.LLM_MODEL?.trim(); } catch { return false; }
}

export async function mayRunAutomatically(dal: TenantDal, now = new Date()): Promise<boolean> {
  if (!modelApproved()) {
    if (!(await dal.find<{ at: Date | string }>('audit_log', { action: 'model.not_approved' })).some((e) => today(new Date(e.at)) === today(now))) await appendAudit(dal, { actor: 'system:usage', action: 'model.not_approved', entity: 'usage:model', after: { model: process.env.LLM_MODEL ?? null } });
    return false;
  }
  if (await overMoneyLimit(dal, now)) return false;
  const u = await usageToday(dal, now);
  if (!u.paused) return true;
  const seen = (await dal.find<{ action: string; at: Date | string }>('audit_log', { action: 'usage.limit_reached' })).some((e) => today(new Date(e.at)) === today(now));
  if (!seen) await appendAudit(dal, { actor: 'system:usage', action: 'usage.limit_reached', entity: 'usage:daily', after: { calls: u.calls, limit: u.limit } });
  return false;
}

// Admin only, audited. A whole number of calls, at least 1.
export async function setDailyLimit(a: Actor, n: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new AccountError('Enter a whole number, or 0 for no limit.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, daily_model_calls: n } });
}

// Where to tell the business when a helper's job has failed for good (Session 26, founder 19 Nov 2026). Everyone in the business is told in the bell as well; this adds one address (an owner's phone mail, a shared box).
export const alertEmail = async (dal: TenantDal): Promise<string | null> => ((await settingsOf(dal)) as { alert_email?: string }).alert_email ?? null;
export async function setAlertEmail(a: Actor, email: string): Promise<void> {
  await requireAdmin(a);
  const e = email.trim();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AccountError('Enter an email address like name@example.com, or leave it empty to turn this off.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  const rest = { ...settings }; delete rest.alert_email;
  await updateOrganisation(a, { settings: e ? { ...rest, alert_email: e } : rest });
  await appendAudit(a.dal, { actor: a.profileId, action: 'settings.alert_email', entity: 'organisation:settings', after: { set: !!e } });
}

// Session 27: spend caps on money going OUT (supplier orders). Unset means no cap; no value is guessed. The same number applies to each currency (never converted). Over a cap, only an admin may decide the card.
type Caps = { spend_cap_action?: number; spend_cap_day?: number };
export async function setSpendCaps(a: Actor, caps: { action?: number | null; day?: number | null }): Promise<void> {
  await requireAdmin(a);
  for (const v of [caps.action, caps.day]) if (v != null && (!Number.isFinite(v) || v <= 0)) throw new AccountError('Enter an amount above 0, or leave it empty for no limit.');
  const rest = { ...((await getOrganisation(a))?.settings ?? {}) } as Record<string, unknown> & Caps; delete rest.spend_cap_action; delete rest.spend_cap_day;
  await updateOrganisation(a, { settings: { ...rest, ...(caps.action != null && { spend_cap_action: caps.action }), ...(caps.day != null && { spend_cap_day: caps.day }) } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'settings.spend_caps', entity: 'organisation:settings', after: { action: caps.action ?? null, day: caps.day ?? null } });
}

/** Why this card is over a cap, or null. Only supplier orders spend money; the day's total counts orders already approved today plus this one. */
export async function overSpendCap(dal: TenantDal, approvalId: string, now = new Date()): Promise<string | null> {
  const [o] = await dal.find<{ id: string; total: number | string; currency: string }>('supplier_orders', { approval_id: approvalId });
  if (!o) return null;
  const caps = (await settingsOf(dal)) as Caps, total = Number(o.total);
  if (caps.spend_cap_action != null && total > caps.spend_cap_action) return `This order (${total} ${o.currency}) is over the limit of ${caps.spend_cap_action} for one order, so an admin must decide it.`;
  if (caps.spend_cap_day != null) {
    const sent = (await dal.find<{ id: string; total: number | string; currency: string; status: string; approved_at: Date | string | null }>('supplier_orders'))
      .filter((x) => x.id !== o.id && x.currency === o.currency && ['approved', 'sent', 'paid'].includes(x.status) && x.approved_at && today(new Date(x.approved_at)) === today(now)).reduce((n, x) => n + Number(x.total), 0);
    if (sent + total > caps.spend_cap_day) return `Orders today would reach ${sent + total} ${o.currency}, over the daily limit of ${caps.spend_cap_day}, so an admin must decide this one.`;
  }
  return null;
}

export const spendCaps = async (dal: TenantDal): Promise<{ action: number | null; day: number | null }> => { const c = (await settingsOf(dal)) as Caps; return { action: c.spend_cap_action ?? null, day: c.spend_cap_day ?? null }; };
