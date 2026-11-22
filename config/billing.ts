import { usageToday } from './usage.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Billing as used (Session 29, founder 6 Nov 2026: "billed as used"). The bill is the usage the platform already records (model calls and
// helper-computer minutes, the same numbers as the daily ceiling), added up per day. Prices are the platform's to set and are NOT guessed:
// with BILL_PER_1000_CALLS and BILL_PER_COMPUTER_MINUTE unset, the owner sees the amounts of use and no money figure.
export interface Bill { month: string; days: { day: string; calls: number; minutes: number }[]; calls: number; minutes: number; amount: number | null; currency: string | null }

const rate = (k: string) => { const n = Number(process.env[k]); return process.env[k] && Number.isFinite(n) && n >= 0 ? n : null; };

// ponytail: one usageToday() per day (about 30 scans); a per-day usage table when a business is big enough for that to be slow.
export async function billFor(dal: TenantDal, month: string, now = new Date()): Promise<Bill> {
  const [y, m] = month.split('-').map(Number), days: Bill['days'] = [];
  for (let d = new Date(Date.UTC(y, m - 1, 1)); d.getUTCMonth() === m - 1 && d <= now; d = new Date(+d + 864e5)) {
    const u = await usageToday(dal, d);
    days.push({ day: d.toISOString().slice(0, 10), calls: u.calls, minutes: u.minutes });
  }
  const calls = days.reduce((n, d) => n + d.calls, 0), minutes = Math.round(days.reduce((n, d) => n + d.minutes, 0) * 10) / 10;
  const perCalls = rate('BILL_PER_1000_CALLS'), perMin = rate('BILL_PER_COMPUTER_MINUTE');
  const amount = perCalls === null && perMin === null ? null : Math.round(((perCalls ?? 0) * calls / 1000 + (perMin ?? 0) * minutes) * 100) / 100;
  return { month, days, calls, minutes, amount, currency: amount === null ? null : process.env.BILL_CURRENCY ?? null };
}
