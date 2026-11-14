import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';

// Exchange rates (founder, 13 Nov 2026): set by an admin, dated, and used only when a quote has to be in one currency. No rate is ever looked up, guessed or assumed: with
// none set, a quote that needs one stops and says which. The newest rate for a pair wins; the older ones stay in the list as the record. A rate only converts directly or the
// other way round (1 / rate), never through a third currency.
export interface FxRate { from: string; to: string; rate: number; as_of: string; by: string }
const CODE = /^[A-Z]{3}$/;

export async function listFx(a: Actor): Promise<FxRate[]> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { fx_rates?: FxRate[] };
  return Array.isArray(s.fx_rates) ? s.fx_rates : [];
}

export async function setFxRate(a: Actor, o: { from: string; to: string; rate: number }, now = new Date()): Promise<void> {
  await requireAdmin(a);
  const from = o.from.trim().toUpperCase(), to = o.to.trim().toUpperCase();
  if (!CODE.test(from) || !CODE.test(to)) throw new AccountError('Use the three-letter currency codes, for example USD and MYR.');
  if (from === to) throw new AccountError('Choose two different currencies.');
  if (!(Number.isFinite(o.rate) && o.rate > 0)) throw new AccountError('The rate must be a number above zero.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  const next = [...(await listFx(a)), { from, to, rate: o.rate, as_of: now.toISOString().slice(0, 10), by: a.profileId }].slice(-200);
  await updateOrganisation(a, { settings: { ...settings, fx_rates: next } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'fx.rate_set', entity: `fx:${from}${to}`, after: { from, to, rate: o.rate, as_of: now.toISOString().slice(0, 10) } });
}

// How many `to` one `from` is worth, and when that rate was set; null when no rate for the pair is set (either way round).
export async function fxRate(a: Actor, from: string, to: string): Promise<{ rate: number; as_of: string } | null> {
  if (from === to) return { rate: 1, as_of: '' };
  const all = await listFx(a);
  const direct = [...all].reverse().find((r) => r.from === from && r.to === to);
  const inverse = [...all].reverse().find((r) => r.from === to && r.to === from);
  if (direct && (!inverse || all.indexOf(direct) > all.indexOf(inverse))) return { rate: direct.rate, as_of: direct.as_of };
  return inverse ? { rate: 1 / inverse.rate, as_of: inverse.as_of } : null;
}
