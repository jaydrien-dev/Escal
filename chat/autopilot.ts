import { randomUUID } from 'node:crypto';
import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { approve } from '../approvals/approvals.ts';
import { ACTIONS } from '../approvals/actions.ts';
import { AUTOPILOT_DELAY_MINUTES, AUTOPILOT_HOLD_LONG_MINUTES, AUTOPILOT_KINDS, AUTOPILOT_LONG_KINDS, AUTOPILOT_MAX_LONG_PER_DAY, AUTOPILOT_MAX_PER_DAY, AUTOPILOT_MAX_PER_RUN, AUTOPILOT_SILENCE_HOURS, AUTOPILOT_STEPS, AUTOPILOT_MIN_RATE, AUTOPILOT_MIN_SEEN, AUTOPILOT_UNSTEADY_BAD, AUTOPILOT_UNSTEADY_WINDOW } from '../config/asks.ts';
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
export interface Allowance { kinds: string[]; limit: number; currency: string; daily: number; silence: boolean }
export async function allowance(dal: TenantDal): Promise<Allowance> {
  const s = ((await dal.find<{ settings: { allowance?: Partial<Allowance> } | null }>('organisations'))[0]?.settings?.allowance) ?? {};
  return { kinds: (s.kinds ?? []).filter((k) => (GRANTABLE as readonly string[]).includes(k)), limit: Math.max(0, Number(s.limit) || 0), currency: (ALLOWANCE_CURRENCIES as readonly string[]).includes(s.currency ?? '') ? s.currency! : ALLOWANCE_CURRENCIES[0], daily: Math.max(0, Number(s.daily) || 0), silence: s.silence !== false }; // silence: a routine message nobody answers for 24 hours goes (on unless an admin switches it off)
}
/** daily: the most money kinds may total in one day under the allowance; 0 (the default) means no daily total, only the per-item limit (founder, 22 Nov 2026: built, but off for now). */
export async function setAllowance(a: Actor, kinds: string[], limit: number, currency: string = ALLOWANCE_CURRENCIES[0], daily = 0, silence = true): Promise<void> {
  await requireAdmin(a);
  const ok = kinds.filter((k) => (GRANTABLE as readonly string[]).includes(k));
  if (!Number.isFinite(limit) || limit < 0 || !Number.isFinite(daily) || daily < 0) throw new Error('the limits must be zero or more');
  if (!(ALLOWANCE_CURRENCIES as readonly string[]).includes(currency)) throw new Error('pick one of the listed currencies');
  const [o] = await a.dal.find<{ id: string; settings: Record<string, unknown> | null }>('organisations');
  const settings = { ...(o?.settings ?? {}), allowance: { kinds: ok, limit, currency, daily, silence } };
  if (o) await a.dal.update('organisations', { settings }, { id: o.id }); else await a.dal.insert('organisations', { id: randomUUID(), settings });
  await appendAudit(a.dal, { actor: `profile:${a.profileId}`, action: 'allowance.set', entity: 'organisation', after: { kinds: ok, limit, currency, daily, silence } });
}
/** One tap at the start: the routine kinds may go by themselves with no warm-up. Money settings are kept as they were (nothing set = money kinds wait). */
export async function allowRoutine(a: Actor): Promise<void> {
  const cur = await allowance(a.dal);
  await setAllowance(a, [...new Set([...cur.kinds, ...(AUTOPILOT_KINDS as readonly string[])])], cur.limit, cur.currency, cur.daily, cur.silence);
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

/** Kinds the owner keeps rejecting or editing: of a kind's last few decisions, enough were not approved clean. Nothing of that kind goes by itself until people approve it cleanly again. */
export async function unsteadyKinds(dal: TenantDal): Promise<Set<string>> {
  const of = await kindsByApproval(dal), by = new Map<string, { at: number; bad: boolean }[]>();
  for (const ap of await dal.find<Ap & { decided_at?: Date | string | null }>('approvals')) {
    const k = of.get(ap.id) ?? (isStep(ap.step) ? ap.step : ap.step === 'post_draft' ? 'post' : undefined);
    if (!k || (ap.status !== 'approved' && ap.status !== 'rejected')) continue;
    (by.get(k) ?? by.set(k, []).get(k)!).push({ at: +new Date(ap.decided_at ?? ap.created_at), bad: ap.status === 'rejected' || !!ap.edited_after });
  }
  const out = new Set<string>();
  for (const [k, xs] of by) if (xs.sort((x, y) => y.at - x.at).slice(0, AUTOPILOT_UNSTEADY_WINDOW).filter((x) => x.bad).length >= AUTOPILOT_UNSTEADY_BAD) out.add(k);
  return out;
}

// A written reply goes by itself only if the platform traced every claim in it (unchecked is stored as 0); older replies without the number always wait.
async function replyChecked(dal: TenantDal, ap: Ap): Promise<boolean> {
  const c = (await dal.find<{ content: { unchecked?: number } | null }>('agent_outputs', { id: (ap.proposal?.source?.ref ?? '').replace('message:', '') }))[0]?.content;
  return c?.unchecked === 0;
}

/** Goes through what waits and does what has earned it, was allowed by the owner, or sat unanswered past the silence rule. Returns how many it did. Never throws. */
export async function sweepAutopilot(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal) || !(await autopilotOn(dal))) return 0;
  const sending = await sendingOn({ dal } as Actor);
  const [m] = await dal.find<{ profile_id: string }>('memberships', { role: 'admin' });
  if (!m) return 0;
  const a = { dal, profileId: m.profile_id, role: 'admin', mfaEnabled: true, mfaVerified: true, sessionId: '' } as Actor;
  const trust = await trustRecord(dal), kinds = await kindsByApproval(dal), unsteady = await unsteadyKinds(dal);
  const thread = new Map((await dal.find<{ approval_id: string | null; thread_id: string | null }>('chat_messages')).filter((x) => x.approval_id && x.thread_id).map((x) => [x.approval_id!, x.thread_id!]));
  const allow = await allowance(dal), stopped = await revokedKinds(dal), today = new Date(now); today.setUTCHours(0, 0, 0, 0);
  const doneToday = new Map<string, number>();
  const log = await dal.find<{ action: string; after: { kind?: string } | null; at: Date | string }>('audit_log');
  for (const e of log) if (e.action === 'autopilot.done' && new Date(e.at) >= today && e.after?.kind) doneToday.set(e.after.kind, (doneToday.get(e.after.kind) ?? 0) + 1);
  for (const k of unsteady) if (!log.some((e) => e.action === 'autopilot.unsteady' && e.after?.kind === k && new Date(e.at) >= today)) await appendAudit(dal, { actor: 'system:autopilot', action: 'autopilot.unsteady', entity: `kind:${k}`, after: { kind: k } }).catch(() => undefined);
  const long = new Set<string>(AUTOPILOT_LONG_KINDS);
  let n = 0;
  for (const ap of await dal.find<Ap>('approvals', { status: 'pending' })) {
    if (n >= AUTOPILOT_MAX_PER_RUN) break;
    const step = isStep(ap.step) && ap.proposal?.after != null; // a record card with a real answer to confirm
    const isPost = ap.step === 'post_draft';
    const kind = step ? ap.step : isPost ? 'post' : ap.step === 'quote_review' ? 'quote' : kinds.get(ap.id), th = thread.get(ap.id);
    // The owner's briefing for this chat, or the owner's standing allowance, can grant a kind outright (no earned trust needed); money kinds need a per-item limit.
    const bk = ap.step === 'quote_review' ? 'quote' : isPost ? 'post' : kinds.get(ap.id);
    if (!kind || stopped.has(kind) || unsteady.has(kind)) continue;
    const age = now.getTime() - +new Date(ap.created_at);
    if (age < (long.has(kind) ? AUTOPILOT_HOLD_LONG_MINUTES : AUTOPILOT_DELAY_MINUTES) * 60_000) continue; // a person can still step in (the undo window)
    if (long.has(kind) && ((doneToday.get(kind) ?? 0) >= AUTOPILOT_MAX_LONG_PER_DAY || (kind === 'reply' && !(await replyChecked(dal, ap))))) continue;
    const viaBrief = !!(th && bk && await briefAllows(dal, th, ap as never, bk, now));
    const viaAllow = !!(bk && allow.kinds.includes(bk) && await moneyWithin(dal, ap as never, bk, allow.limit, now, allow.currency) && await withinDaily(dal, ap as never, bk, allow, now));
    const byBrief = !!(sending && bk && (th || isPost) && (viaBrief || viaAllow));
    const earned = hasEarnedTrust(trust.get(kind)) && (step || (sending && !!th && (AUTOPILOT_KINDS as readonly string[]).includes(kind))) && (doneToday.get(kind) ?? 0) < AUTOPILOT_MAX_PER_DAY;
    // Nobody answered a routine message for a day: it goes (an admin can switch this off). Never for money, replies or posts.
    const bySilence = !byBrief && !earned && allow.silence && sending && !!th && (AUTOPILOT_KINDS as readonly string[]).includes(kind) && age >= AUTOPILOT_SILENCE_HOURS * 3_600_000 && (doneToday.get(kind) ?? 0) < AUTOPILOT_MAX_PER_DAY;
    if (!byBrief && !earned && !bySilence) continue;
    const amount = byBrief && bk && allow.kinds.includes(bk) && MONEY.has(bk) ? (await moneyOf(dal, ap as never, bk))?.amount : undefined;
    try {
      if (step || isPost) await approve(a, ap.id); else await doIt(a, th!, ap.id);
      const k = byBrief ? bk! : kind;
      await appendAudit(dal, { actor: 'system:autopilot', action: 'autopilot.done', entity: `approval:${ap.id}`, after: byBrief ? { kind: k, brief: true, ...(allow.kinds.includes(k) && { allowance: true, ...(amount != null && { amount }) }) } : bySilence ? { kind: k, silence: true } : { kind: k, decided: trust.get(k)!.decided, clean: trust.get(k)!.clean } });
      n++; doneToday.set(k, (doneToday.get(k) ?? 0) + 1);
    } catch { /* anything odd is left for a person */ }
  }
  return n;
}
