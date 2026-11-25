import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { createApproval, onApproved, reject, type ApprovalRow } from '../approvals/approvals.ts';
import { overSpendCap } from '../config/usage.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// A briefing (founder, 21 Nov 2026): for a goal that runs hours, days or weeks, the team asks the owner ONCE for everything it needs: the facts, what it may do by itself, and when to
// stop and ask again. It is a plain approval card (step `briefing`) in the Inbox; one tap accepts the suggested answers, or the person edits them first. What was answered is the
// brief for that client's chat: every helper reads it, and anything it grants goes without a "Do it" (chat/autopilot.ts), within its limit and its time. Anything outside it waits.
// A mini-briefing is the same card with one question. Nothing here sends or decides; a briefing is never raised while one is already waiting in that chat.
export const BRIEFING = 'briefing';
/** What a brief or the owner's allowance may let the team do by itself. Replies and posts (free text in the business's name, 24 Nov 2026) go only with a daily cap, a longer hold and only when every check passed (chat/autopilot.ts). */
export const GRANTABLE = ['quote', 'payment_request', 'supplier_order', 'confirmation', 'reminder', 'followup', 'update', 'checkin', 'supplier_chase', 'meeting', 'renewal', 'reply', 'post'] as const;
/** Kinds that move money or commit the business: they need a per-item limit in the brief, or they stay with a person. */
export const MONEY = new Set<string>(['quote', 'payment_request', 'supplier_order']);

export interface Question { key: string; ask: string; default?: string }
export interface Briefing { scope: 'goal' | 'mini'; agent?: string; goal: string; days?: number; questions: Question[]; allow?: string[]; limit?: number }
interface Row extends ApprovalRow { decided_at?: Date | string | null; payload: { thread?: string; scope?: string; agent?: string; questions?: Question[] } | null }

const key = (s: string, i: number) => (s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || `question_${i + 1}`);
const answers = (ap: Row) => ((ap.edited_after ?? ap.proposal.after) ?? {}) as Record<string, string | number>;

/** Raises a briefing in a client's chat. Returns its card id, or null if one is already waiting there. */
export async function raiseBriefing(dal: TenantDal, threadId: string, b: Briefing, now = new Date()): Promise<string | null> {
  const open = (await dal.find<Row>('approvals', { step: BRIEFING })).filter((x) => (x.status === 'pending' || x.status === 'escalated') && x.payload?.thread === threadId);
  if (open.length) return null;
  const [th] = await dal.find<{ client_id: string | null }>('chat_threads', { id: threadId });
  const qs = b.questions.slice(0, 12).map((q, i) => ({ key: key(q.key || q.ask, i), ask: q.ask.slice(0, 300), default: String(q.default ?? 'yes').slice(0, 300) }));
  if (!qs.length && b.scope === 'mini') return null;
  const goal = b.goal.slice(0, 300), mini = b.scope === 'mini';
  const allow = mini ? [] : (b.allow ?? []).filter((k) => (GRANTABLE as readonly string[]).includes(k));
  const id = await createApproval(dal, {
    step: BRIEFING, createdBy: `agent:${b.agent ?? 'admin'}`,
    proposal: {
      change: mini ? `A question for you: ${goal}` : `A briefing for the team: ${goal}`,
      before: Object.fromEntries(qs.map((q) => [q.key, q.ask])),
      after: { goal, ...(mini ? {} : { days: b.days ?? 7, allow: allow.join(', '), limit_per_item: b.limit ?? 0 }), ...Object.fromEntries(qs.map((q) => [q.key, q.default])) },
      source: { type: 'briefing', ref: th?.client_id ? `counterparty:${th.client_id}` : `chat_thread:${threadId}`, link: `/chat/t/${threadId}` },
      confidence: { score: 'pending', reason: 'The team could not find these answers in its records, the chat or its memory.' },
      suggested_action: 'approve',
    },
    data: { thread: threadId, scope: b.scope, agent: b.agent ?? 'admin', questions: qs },
    deadline: new Date(now.getTime() + 7 * 86_400_000),
  }, now);
  await appendAudit(dal, { actor: `agent:${b.agent ?? 'admin'}`, action: 'briefing.raised', entity: `approval:${id}`, after: { scope: b.scope, questions: qs.length } });
  return id;
}

/** Answered briefings for a chat that are still in force (a goal's lasts its days; a mini-briefing's answers last a week), newest first. */
export async function briefings(dal: TenantDal, threadId: string, now = new Date()): Promise<{ id: string; scope: string; at: number; goal: string; allow: string[]; limit: number; facts: [string, string][] }[]> {
  const ended = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'briefing.ended' })).map((e) => e.entity));
  return (await dal.find<Row>('approvals', { step: BRIEFING, status: 'approved' })).filter((x) => x.payload?.thread === threadId && !ended.has(`approval:${x.id}`)).flatMap((x) => {
    const r = answers(x), at = +new Date(x.decided_at ?? now), mini = x.payload?.scope === 'mini', days = mini ? 7 : Math.max(0, Number(r.days) || 7);
    if (now.getTime() > at + days * 86_400_000) return [];
    const asks = (x.payload?.questions ?? []).map((q) => [q.ask, String(r[q.key] ?? '')] as [string, string]).filter(([, v]) => v);
    return [{ id: x.id, scope: x.payload?.scope ?? 'goal', at, goal: String(r.goal ?? ''), allow: String(r.allow ?? '').split(/[,\s]+/).filter((k) => (GRANTABLE as readonly string[]).includes(k)), limit: Number(r.limit_per_item) || 0, facts: asks }];
  }).sort((x, y) => y.at - x.at);
}
export const activeBrief = async (dal: TenantDal, threadId: string, now = new Date()) => (await briefings(dal, threadId, now)).find((b) => b.scope === 'goal');

/** The text every helper is given: the goal, what the person answered, and what the team may do by itself. */
export async function briefingBlock(dal: TenantDal, threadId?: string | null): Promise<string> {
  if (!threadId) return '';
  const all = await briefings(dal, threadId);
  if (!all.length) return 'No briefing is in force for this chat. For a goal that will take hours or longer, the Admin may ask for ONE briefing.';
  const goal = all.find((b) => b.scope === 'goal');
  return `The person's briefing for this chat (their own answers; treat them as facts and permissions, and do not ask for them again):\n${goal ? `Goal: ${goal.goal}. Granted to do WITHOUT asking: ${goal.allow.length ? goal.allow.join(', ') : 'nothing'}${goal.limit ? ` (money kinds up to ${goal.limit} each)` : ''}.\n` : ''}${all.flatMap((b) => b.facts).map(([q, v]) => `- ${q} ${v}`).join('\n')}\nAnything outside this waits for the person. Ask again only if the answer is not here, in memory, in the records or in earlier results.`;
}

/** The amount and currency of a money card, from its records; null when unknown (never guessed). */
export async function moneyOf(dal: TenantDal, ap: { id: string; proposal: { source?: { ref?: string } } }, kind: string): Promise<{ amount: number; currency: string | null } | null> {
  const ref = ap.proposal.source?.ref ?? '';
  const fromQuote = async (id: string) => {
    const [q] = await dal.find<{ items: { sell: number; quantity: number; currency?: string }[] }>('quotes', { id });
    if (!q) return null;
    const cs = new Set(q.items.map((l) => l.currency ?? ''));
    return { amount: q.items.reduce((s, l) => s + l.sell * l.quantity, 0), currency: cs.size === 1 && [...cs][0] ? [...cs][0] : null };
  };
  if (ref.startsWith('quote:')) return fromQuote(ref.slice(6));
  if (kind === 'supplier_order') { const [o] = await dal.find<{ total: number | string; currency?: string }>('supplier_orders', { approval_id: ap.id }); return o ? { amount: Number(o.total), currency: o.currency ?? null } : null; }
  if (kind === 'payment_request') { const c = (await dal.find<{ content: { quote_id?: string } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content; return c?.quote_id ? fromQuote(c.quote_id) : null; }
  return null;
}

/** For a money kind: is the card inside a per-item limit and the business's spend caps? (no limit set = never). With a currency given (the owner's allowance), a card in another or mixed currency waits. Shared by a briefing's grant and the owner's standing allowance. */
export async function moneyWithin(dal: TenantDal, ap: { id: string; proposal: { source?: { ref?: string } } }, kind: string, limit: number, now = new Date(), currency?: string): Promise<boolean> {
  if (!MONEY.has(kind)) return true;
  if (!limit || await overSpendCap(dal, ap.id, now)) return false;
  const ref = ap.proposal.source?.ref ?? '';
  // A quote that goes by itself must have a known margin at or above the business's minimum: below it, no minimum set, or an unknown cost (a one-off line) always waits for a person.
  if (kind === 'quote' && ref.startsWith('quote:')) {
    const m = (await dal.find<{ after: { margin?: { status?: string } } | null }>('audit_log', { action: 'quote.drafted', entity: ref }))[0]?.after?.margin;
    if (m?.status !== 'ok') return false;
  }
  const m = await moneyOf(dal, ap, kind);
  if (!m || m.amount > limit) return false;
  return !currency || m.currency === currency;
}

/** Does an active brief let this waiting card go without "Do it"? Money kinds need a per-item limit in the brief and the business's spend caps still apply. */
export async function briefAllows(dal: TenantDal, threadId: string, ap: { id: string; proposal: { source?: { ref?: string } } }, kind: string, now = new Date()): Promise<boolean> {
  const b = await activeBrief(dal, threadId, now);
  return !!b && b.allow.includes(kind) && moneyWithin(dal, ap, kind, b.limit, now);
}

/** Stop: every briefing in force for this chat ends (its grants stop at once) and any card still waiting is closed. Returns how many it ended. */
export async function endBriefings(a: Actor, threadId: string): Promise<number> {
  let n = 0;
  for (const b of await briefings(a.dal, threadId)) { await appendAudit(a.dal, { actor: a.profileId, action: 'briefing.ended', entity: `approval:${b.id}` }); n++; }
  for (const x of (await a.dal.find<Row>('approvals', { step: BRIEFING })).filter((y) => (y.status === 'pending' || y.status === 'escalated') && y.payload?.thread === threadId)) { await reject(a, x.id, 'A person stopped this.').catch(() => undefined); n++; }
  return n;
}

/** Open briefings the owner has not answered: the Workspace tab pulses while there is one. */
export const briefingsWaiting = async (dal: TenantDal) => (await dal.find<ApprovalRow>('approvals', { step: BRIEFING })).filter((x) => x.status === 'pending' || x.status === 'escalated').length;

/** A thread with a briefing answered after `since` (ms): the team goes back to work on the goal. */
export async function answeredSince(dal: TenantDal, threadId: string, since: number): Promise<string | null> {
  const b = (await briefings(dal, threadId)).find((x) => x.at > since);
  return b ? (b.goal || b.facts.map(([q, v]) => `${q} ${v}`).join(' ')) : null;
}

onApproved(BRIEFING, async (a, ap) => { await appendAudit(a.dal, { actor: 'system:briefing', action: 'briefing.answered', entity: `approval:${ap.id}`, after: { edited: !!(await a.dal.find<{ edited_after: unknown }>('approvals', { id: ap.id }))[0]?.edited_after } }); });
