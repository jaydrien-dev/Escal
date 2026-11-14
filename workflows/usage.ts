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
  const runs = (await dal.find<{ sandbox: boolean; status: string; model_calls: number; created_at: Date | string }>('runs')).filter((r) => !r.sandbox && today(new Date(r.created_at)) === today(now));
  const tasks = (await dal.find<{ status: string; model_calls: number; created_at: Date | string }>('agent_tasks')).filter((t) => today(new Date(t.created_at)) === today(now));
  // Mail read into a draft (a reply or a quote) is automatic work too: one model call each.
  const drafted = (await dal.find<{ action: string; at: Date | string; after: { calls?: number } | null }>('audit_log')).filter((e) => (e.action === 'client.reply_drafted' || e.action === 'client.quote_read' || e.action === 'chat.compacted' || e.action === 'meeting.minutes_made') && today(new Date(e.at)) === today(now)).reduce((n, e) => n + (e.after?.calls ?? 1), 0);
  // Jobs on portals (a helper's machine) drive the model too: they count against the same ceiling.
  const portal = (await dal.find<{ status: string; model_calls: number; created_at: Date | string }>('portal_runs')).filter((r) => today(new Date(r.created_at)) === today(now));
  const calls = runs.reduce((n, r) => n + Number(r.model_calls), 0) + tasks.reduce((n, t) => n + Number(t.model_calls), 0) + portal.reduce((n, r) => n + Number(r.model_calls), 0) + drafted;
  const limit = await dailyLimit(dal);
  return { minutes: await computerMinutesToday(dal, now), minutesLimit: await computerLimit(dal), calls, stopped: runs.filter((r) => r.status === 'escalated' || r.status === 'rejected').reduce((n, r) => n + Number(r.model_calls), 0) + tasks.filter((t) => t.status === 'failed' || t.status === 'stopped').reduce((n, t) => n + Number(t.model_calls), 0) + portal.filter((r) => r.status === 'failed' || r.status === 'stopped').reduce((n, r) => n + Number(r.model_calls), 0), limit, paused: calls >= limit };
}

type OrgSettings = { daily_model_calls?: number; daily_computer_minutes?: number; utc_offset_minutes?: number } | null;
const settingsOf = async (dal: TenantDal) => (await dal.find<{ settings: OrgSettings }>('organisations'))[0]?.settings ?? {};
export const computerLimit = async (dal: TenantDal) => (await settingsOf(dal)).daily_computer_minutes ?? DAILY_COMPUTER_MINUTES;
export const utcOffsetMinutes = async (dal: TenantDal) => (await settingsOf(dal)).utc_offset_minutes ?? 0;

// Machine time used today, in minutes: finished jobs by their recorded seconds, a job still running by the time since it began (a job ends by itself within 20 minutes).
export async function computerMinutesToday(dal: TenantDal, now = new Date()): Promise<number> {
  const rows = (await dal.find<{ sandbox_seconds: number | string; finished_at: Date | string | null; created_at: Date | string }>('portal_runs')).filter((r) => today(new Date(r.created_at)) === today(now));
  const secs = rows.reduce((n, r) => n + (r.finished_at ? Number(r.sandbox_seconds) : Math.min(1200, Math.max(Number(r.sandbox_seconds), (+now - +new Date(r.created_at)) / 1000))), 0);
  return Math.round(secs / 6) / 10;
}

// Called before a job on the helpers' machine starts. At the cap no machine is started, whatever the model ceiling says.
export async function mayUseComputer(dal: TenantDal, now = new Date()): Promise<boolean> {
  return (await computerMinutesToday(dal, now)) < (await computerLimit(dal));
}

export async function setComputerLimit(a: Actor, n: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw new AccountError('Enter a whole number of minutes, 1 or more.');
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
export async function mayRunAutomatically(dal: TenantDal, now = new Date()): Promise<boolean> {
  const u = await usageToday(dal, now);
  if (!u.paused) return true;
  const seen = (await dal.find<{ action: string; at: Date | string }>('audit_log', { action: 'usage.limit_reached' })).some((e) => today(new Date(e.at)) === today(now));
  if (!seen) await appendAudit(dal, { actor: 'system:usage', action: 'usage.limit_reached', entity: 'usage:daily', after: { calls: u.calls, limit: u.limit } });
  return false;
}

// Admin only, audited. A whole number of calls, at least 1.
export async function setDailyLimit(a: Actor, n: number): Promise<void> {
  await requireAdmin(a);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw new AccountError('Enter a whole number of 1 or more.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, daily_model_calls: n } });
}
