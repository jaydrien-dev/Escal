import { fileURLToPath } from 'node:url';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { openPostgres } from './postgres.ts';
import { openDatabase, prepare } from './start.ts';

// What each business costs against what it brings in, for the platform team (Session 26). Cost is what was RECORDED (model calls, computer minutes), turned into money only with
// the rates the host sets (COST_PER_MODEL_CALL, COST_PER_COMPUTER_MINUTE, COST_CURRENCY); with no rate it says so instead of guessing. Revenue is only the payments the business's
// own team marked as received (the platform cannot see money arrive), per currency, never added across currencies.
export interface CostRow { tenant: string; calls: number; failedCalls: number; minutes: number; cost: number | null; revenue: Record<string, number>; payments: number }
export async function businessCosts(db: Queryable, days = 30, now = new Date(), rates: { call?: number; minute?: number } = {}): Promise<CostRow[]> {
  const since = now.getTime() - days * 86_400_000, inWindow = (d: Date | string) => new Date(d).getTime() >= since;
  const out: CostRow[] = [];
  for (const id of await listTenantIds(db)) {
    const dal = new TenantDal(db, id);
    const tasks = (await dal.find<{ model_calls: number; status: string; created_at: Date | string }>('agent_tasks')).filter((t) => inWindow(t.created_at));
    const runs = (await dal.find<{ model_calls: number; status: string; sandbox_seconds: number | string; created_at: Date | string }>('portal_runs')).filter((r) => inWindow(r.created_at));
    const calls = tasks.reduce((n, t) => n + Number(t.model_calls), 0) + runs.reduce((n, r) => n + Number(r.model_calls), 0);
    const failedCalls = [...tasks, ...runs].filter((x) => x.status === 'failed' || x.status === 'stopped').reduce((n, x) => n + Number(x.model_calls), 0);
    const minutes = Math.round(runs.reduce((n, r) => n + Number(r.sandbox_seconds), 0) / 6) / 10;
    const paid = (await dal.find<{ amount: number | string | null; currency: string | null; status: string; marked_at: Date | string }>('client_payments')).filter((p) => (p.status === 'received' || p.status === 'confirmed') && inWindow(p.marked_at));
    const revenue: Record<string, number> = {};
    for (const p of paid) if (p.amount !== null) revenue[p.currency ?? '?'] = (revenue[p.currency ?? '?'] ?? 0) + Number(p.amount);
    out.push({ tenant: id, calls, failedCalls, minutes, cost: rates.call === undefined && rates.minute === undefined ? null : calls * (rates.call ?? 0) + minutes * (rates.minute ?? 0), revenue, payments: paid.length });
  }
  return out.sort((x, y) => (y.cost ?? y.calls) - (x.cost ?? x.calls));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.POSTGRES_URL;
  const db = url ? openPostgres(url, process.env.POSTGRES_ADMIN_URL) : await openDatabase(process.env.DATA_DIR ?? './data');
  if (url) await prepare(db);
  const num = (v: string | undefined) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const rates = { call: num(process.env.COST_PER_MODEL_CALL), minute: num(process.env.COST_PER_COMPUTER_MINUTE) }, cur = process.env.COST_CURRENCY ?? '';
  const rows = await businessCosts(db, Number(process.env.COST_DAYS ?? 30), new Date(), rates);
  console.log(`Last ${process.env.COST_DAYS ?? 30} days, per business. Cost = recorded model calls and computer minutes${rates.call === undefined && rates.minute === undefined ? ' (no rate set: COST_PER_MODEL_CALL / COST_PER_COMPUTER_MINUTE, so only counts are shown)' : ` at the rates you set (${cur})`}. Revenue = payments the business's own team marked received.\n`);
  for (const r of rows) console.log(`${r.tenant}  calls ${r.calls} (${r.failedCalls} on runs that failed)  computer ${r.minutes} min  cost ${r.cost === null ? 'not priced' : `${r.cost.toFixed(2)} ${cur}`}  revenue ${Object.entries(r.revenue).map(([c, v]) => `${v} ${c}`).join(', ') || 'none marked'}${r.cost !== null && cur && r.revenue[cur] !== undefined ? `  (cost is ${((r.cost / r.revenue[cur]) * 100).toFixed(1)}% of revenue)` : ''}`);
  await (db as { close(): Promise<unknown> }).close();
}
