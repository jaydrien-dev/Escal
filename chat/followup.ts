import type { Actor } from '../accounts/accounts.ts';
import { MAX_NUDGES_PER_QUOTE, QUIET_QUOTE_BUSINESS_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { prepareFollowUp } from './session.ts';

// Quiet quotes (Phase 1): a quote that was approved and then met silence gets a follow-up drafted for one tap. Nothing is sent from here: the draft
// is a card in the client's session like every other message. Silence is not consent and not a reason to keep nagging: it stops at
// MAX_NUDGES_PER_QUOTE, when the client writes, when the client moves on from Quoted, or while an earlier follow-up still waits for a person.
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

// Whole business days (Monday to Friday) from one moment to another. ponytail: weekends only, no public holidays or per-organisation working days.
export function businessDaysBetween(from: Date, to: Date): number {
  let n = 0;
  for (const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())); d.getTime() < Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()); d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() === 6 || d.getUTCDay() === 0) continue;
    n++;
  }
  return n;
}

interface Aud { action: string; entity: string; at: Date | string; after: { quote?: string; approval?: string } | null }

export async function sweepQuiet(dal: TenantDal, now = new Date()): Promise<number> {
  const a = system(dal);
  const clients = (await dal.find<{ id: string; stage: string | null }>('counterparties', { type: 'client' })).filter((c) => c.stage === 'Quoted');
  if (!clients.length) return 0;
  const audit = await dal.find<Aud>('audit_log');
  const at = (e: Aud) => new Date(e.at);
  let drafted = 0;
  for (const c of clients) {
    const quotes = (await dal.find<{ id: string; status: string }>('quotes', { client_id: c.id, status: 'approved' }));
    const approvedAt = (qid: string) => audit.filter((e) => e.action === 'quote.approved' && e.entity === `quote:${qid}`).map(at).sort((x, y) => +y - +x)[0];
    const latest = quotes.map((q) => ({ id: q.id, at: approvedAt(q.id) })).filter((q) => q.at).sort((x, y) => +y.at - +x.at)[0];
    if (!latest) continue;
    const wrote = audit.some((e) => (e.action === 'client.email_joined' || e.action === 'client.opened_from_email') && e.entity === `counterparty:${c.id}` && at(e) > latest.at);
    if (wrote) continue;
    const nudges = audit.filter((e) => e.action === 'client.followup_drafted' && e.entity === `counterparty:${c.id}` && e.after?.quote === latest.id);
    if (nudges.length >= MAX_NUDGES_PER_QUOTE) continue;
    const last = nudges.map(at).sort((x, y) => +y - +x)[0] ?? latest.at;
    if (businessDaysBetween(last, now) < QUIET_QUOTE_BUSINESS_DAYS) continue;
    const open = await Promise.all(nudges.map(async (e) => (e.after?.approval ? (await dal.find<{ status: string }>('approvals', { id: e.after.approval }))[0]?.status : undefined)));
    if (open.some((s) => s === 'pending' || s === 'escalated')) continue; // the last one is still waiting for a person
    const thread = (await dal.find<{ id: string }>('chat_threads', { client_id: c.id }))[0];
    if (!thread) continue;
    await prepareFollowUp(a, thread.id, latest.id);
    drafted++;
  }
  return drafted;
}

// The sweep runs every minute; this keeps the quiet-quote check to about once an hour per organisation.
const lastRun = new Map<string, number>();
export async function sweepQuietOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepQuiet(dal, now);
}
