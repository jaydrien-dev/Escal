import { randomUUID } from 'node:crypto';
import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { approve } from '../approvals/approvals.ts';
import { ACTIONS } from '../approvals/actions.ts';
import { AUTOPILOT_DELAY_MINUTES, AUTOPILOT_KINDS, AUTOPILOT_MAX_PER_DAY, AUTOPILOT_MAX_PER_RUN, AUTOPILOT_STEPS, AUTOPILOT_MIN_RATE, AUTOPILOT_MIN_SEEN } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { isEnabled, setFlag } from '../config/flags.ts';
import { GRANTABLE, MONEY, briefAllows, moneyOf, moneyWithin } from './briefing.ts';
import { doIt, sendingOn } from './session.ts';

export const autopilotOn = (dal: TenantDal) => isEnabled(dal, 'autopilot');
/** The owner's one yes (an admin, with two-step sign-in, audited). The sweep below acts under this standing grant, which is why it may stand in for a verified admin. */
export async function setAutopilot(a: Actor, on: boolean): Promise<void> { await requireAdmin(a); await setFlag(a.dal, 'autopilot', on, a.profileId); }

// Trust-earned sending (founder, 16 Nov 2026: the business runs itself; a person approves a kind of message the first times, and once people keep approving it unchanged, it
// goes by itself and shows in the report). Only routine kinds in AUTOPILOT_KINDS can earn it: never a quote, a payment request, a supplier order, a renewal or a written reply
// (money, commitments and identity always wait for a person). The admin's sending switch must be on, the big red button stops it, a waiting item is held for
// AUTOPILOT_DELAY_MINUTES so a person can still step in, and one edit or "Not this" lowers the record of that kind. It uses the same "Do it" as a person, and says so in the audit log.
interface Ap { id: string; step: string; status: string; edited_after: unknown; created_at: Date | string; proposal: { source?: { ref?: string }; after?: unknown } | null }

async function kindsByApproval(dal: TenantDal): Promise<Map<string, string>> {
  const kinds = new Map((await dal.find<{ id: string; content: { kind?: string } | null }>('agent_outputs')).map((o) => [`message:${o.id}`, o.content?.kind ?? '']));
  return new Map((await dal.find<Ap>('approvals')).flatMap((ap) => { const k = kinds.get(ap.proposal?.source?.ref ?? ''); return k ? [[ap.id, k] as [string, string]] : []; }));
}

const isStep = (s: string) => (AUTOPILOT_STEPS as readonly string[]).includes(s) && ACTIONS[s]?.risk === 'none' && ACTIONS[s]?.rule === 'routine';
export const allKinds = () => [...AUTOPILOT_KINDS, ...AUTOPILOT_STEPS.filter(isStep)] as string[];

/** For each routine kind: how many people decided, and how many were approved with no change. */
export async function trustRecord(dal: TenantDal): Promise<Map<string, { decided: number; clean: number }>> {
  const of = await kindsByApproval(dal), out = new Map<string, { decided: number; clean: number }>();
  for (const ap of await dal.find<Ap>('approvals')) {
    const k = of.get(ap.id) ?? (isStep(ap.step) ? ap.step : undefined);
    if (!k || (ap.status !== 'approved' && ap.status !== 'rejected')) continue;
    const r = out.get(k) ?? { decided: 0, clean: 0 };
    r.decided++; if (ap.status === 'approved' && !ap.edited_after) r.clean++;
    out.set(k, r);
  }
  return out;
}

type Ev = { action: string; entity: string; at: Date | string };
const kindEvents = (dal: TenantDal) => dal.find<Ev>('audit_log').then((r) => r.filter((e) => e.action.startsWith('autopilot.')).sort((x, y) => +new Date(x.at) - +new Date(y.at)));

/** Kinds the owner has stopped: the latest revoke/restore event per kind wins. Takes effect at once (the sweep reads it every pass). */
export async function revokedKinds(dal: TenantDal): Promise<Set<string>> {
  const out = new Set<string>();
  for (const e of await kindEvents(dal)) { const k = e.entity.replace('kind:', ''); if (e.action === 'autopilot.revoked') out.add(k); else if (e.action === 'autopilot.restored') out.delete(k); }
  return out;
}
export async function setKindRevoked(a: Actor, kind: string, revoked: boolean): Promise<void> {
  await requireAdmin(a);
  if (!allKinds().includes(kind)) throw new Error('not a kind that can run by itself');
  await appendAudit(a.dal, { actor: `profile:${a.profileId}`, action: revoked ? 'autopilot.revoked' : 'autopilot.restored', entity: `kind:${kind}` });
}
/** The plain list of what runs by itself (or is learning, or was stopped). Only routine kinds ever appear. */
export async function autopilotList(dal: TenantDal) {
  const trust = await trustRecord(dal), stopped = await revokedKinds(dal);
  return allKinds().map((kind) => ({ kind, decided: trust.get(kind)?.decided ?? 0, clean: trust.get(kind)?.clean ?? 0, state: stopped.has(kind) ? 'stopped' : hasEarnedTrust(trust.get(kind)) ? 'earned' : 'learning' }));
}

// The owner's standing allowance (director's open conflict 5, docs/direction.md): an admin names the kinds the team may send by itself with no warm-up, and a per-item money limit
// for quote, payment request and supplier order. Nothing is set by default (no kinds, no limit), so nothing changes until the owner chooses; the same pause, spend caps, daily limit and
// sending switch apply, and the owner can take it away at any time.
export const ALLOWANCE_CURRENCIES = ['MYR', 'USD'] as const;
export interface Allowance { kinds: string[]; limit: number; currency: string; daily: number }
export async function allowance(dal: TenantDal): Promise<Allowance> {
  const s = ((await dal.find<{ settings: { allowance?: Partial<Allowance> } | null }>('organisations'))[0]?.settings?.allowance) ?? {};
  return { kinds: (s.kinds ?? []).filter((k) => (GRANTABLE as readonly string[]).includes(k)), limit: Math.max(0, Number(s.limit) || 0), currency: (ALLOWANCE_CURRENCIES as readonly string[]).includes(s.currency ?? '') ? s.currency! : ALLOWANCE_CURRENCIES[0], daily: Math.max(0, Number(s.daily) || 0) };
}
/** daily: the most money kinds may total in one day under the allowance; 0 (the default) means no daily total, only the per-item limit (founder, 22 Nov 2026: built, but off for now). */
export async function setAllowance(a: Actor, kinds: string[], limit: number, currency: string = ALLOWANCE_CURRENCIES[0], daily = 0): Promise<void> {
  await requireAdmin(a);
  const ok = kinds.filter((k) => (GRANTABLE as readonly string[]).includes(k));
  if (!Number.isFinite(limit) || limit < 0 || !Number.isFinite(daily) || daily < 0) throw new Error('the limits must be zero or more');
  if (!(ALLOWANCE_CURRENCIES as readonly string[]).includes(currency)) throw new Error('pick one of the listed currencies');
  const [o] = await a.dal.find<{ id: string; settings: Record<string, unknown> | null }>('organisations');
  const settings = { ...(o?.settings ?? {}), allowance: { kinds: ok, limit, currency, daily } };
  if (o) await a.dal.update('organisations', { settings }, { id: o.id }); else await a.dal.insert('organisations', { id: randomUUID(), settings });
  await appendAudit(a.dal, { actor: `profile:${a.profileId}`, action: 'allowance.set', entity: 'organisation', after: { kinds: ok, limit, currency, daily } });
}
/** One tap at the start: the routine kinds may go by themselves with no warm-up. Money settings are kept as they were (nothing set = money kinds wait). */
export async function allowRoutine(a: Actor): Promise<void> {
  const cur = await allowance(a.dal);
  await setAllowance(a, [...new Set([...cur.kinds, ...(AUTOPILOT_KINDS as readonly string[])])], cur.limit, cur.currency, cur.daily);
}

/** The optional daily total under the allowance (0 = off): money kinds sent by it today, plus this one, must stay at or under it. */
async function withinDaily(dal: TenantDal, ap: { id: string; proposal: { source?: { ref?: string } } }, kind: string, allow: Allowance, now: Date): Promise<boolean> {
  if (!MONEY.has(kind) || !allow.daily) return true;
  const m = await moneyOf(dal, ap, kind);
  if (!m) return false;
  const day = now.toISOString().slice(0, 10);
  const spent = (await dal.find<{ at: Date | string; after: { allowance?: boolean; amount?: number } | null }>('audit_log', { action: 'autopilot.done' })).filter((e) => e.after?.allowance && new Date(e.at).toISOString().slice(0, 10) === day).reduce((n, e) => n + (e.after?.amount ?? 0), 0);
  return spent + m.amount <= allow.daily;
}

export const hasEarnedTrust = (r?: { decided: number; clean: number }) => !!r && r.decided >= AUTOPILOT_MIN_SEEN && r.clean / r.decided >= AUTOPILOT_MIN_RATE;

/** Goes through what waits and does what has earned it. Returns how many it did. Never throws. */
export async function sweepAutopilot(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal) || !(await autopilotOn(dal))) return 0;
  const sending = await sendingOn({ dal } as Actor);
  const [m] = await dal.find<{ profile_id: string }>('memberships', { role: 'admin' });
  if (!m) return 0;
  const a = { dal, profileId: m.profile_id, role: 'admin', mfaEnabled: true, mfaVerified: true, sessionId: '' } as Actor;
  const trust = await trustRecord(dal), kinds = await kindsByApproval(dal);
  const thread = new Map((await dal.find<{ approval_id: string | null; thread_id: string | null }>('chat_messages')).filter((x) => x.approval_id && x.thread_id).map((x) => [x.approval_id!, x.thread_id!]));
  const allow = await allowance(dal), stopped = await revokedKinds(dal), today = new Date(now); today.setUTCHours(0, 0, 0, 0);
  const doneToday = new Map<string, number>();
  for (const e of await dal.find<{ action: string; after: { kind?: string } | null; at: Date | string }>('audit_log', { action: 'autopilot.done' })) if (new Date(e.at) >= today && e.after?.kind) doneToday.set(e.after.kind, (doneToday.get(e.after.kind) ?? 0) + 1);
  let n = 0;
  for (const ap of await dal.find<Ap>('approvals', { status: 'pending' })) {
    const step = isStep(ap.step) && ap.proposal?.after != null; // a record card with a real answer to confirm
    const kind = step ? ap.step : kinds.get(ap.id), th = thread.get(ap.id);
    if (n >= AUTOPILOT_MAX_PER_RUN) break;
    // The owner's briefing for this chat can grant a kind outright (chat/briefing.ts): no earned trust needed, within the brief's own limit and days. Everything else needs earned trust as before.
    const bk = ap.step === 'quote_review' ? 'quote' : kinds.get(ap.id), byBrief = !!(th && sending && bk && !stopped.has(bk) && ((await briefAllows(dal, th, ap as never, bk, now)) || (allow.kinds.includes(bk) && await moneyWithin(dal, ap as never, bk, allow.limit, now, allow.currency) && await withinDaily(dal, ap as never, bk, allow, now))));
    if (!byBrief && (!kind || (step ? false : !sending || !th || !(AUTOPILOT_KINDS as readonly string[]).includes(kind)) || !hasEarnedTrust(trust.get(kind)) || stopped.has(kind) || (doneToday.get(kind) ?? 0) >= AUTOPILOT_MAX_PER_DAY)) continue;
    if (now.getTime() - +new Date(ap.created_at) < AUTOPILOT_DELAY_MINUTES * 60_000) continue; // a person can still step in
    const amount = byBrief && bk && allow.kinds.includes(bk) && MONEY.has(bk) ? (await moneyOf(dal, ap as never, bk))?.amount : undefined;
    try {
      if (step) await approve(a, ap.id); else await doIt(a, th!, ap.id);
      const k = byBrief ? bk! : kind!;
      await appendAudit(dal, { actor: 'system:autopilot', action: 'autopilot.done', entity: `approval:${ap.id}`, after: byBrief ? { kind: k, brief: true, ...(allow.kinds.includes(k) && { allowance: true, ...(amount != null && { amount }) }) } : { kind: k, decided: trust.get(k)!.decided, clean: trust.get(k)!.clean } });
      n++; doneToday.set(k, (doneToday.get(k) ?? 0) + 1);
    } catch { /* anything odd is left for a person */ }
  }
  return n;
}
