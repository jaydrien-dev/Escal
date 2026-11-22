import { randomUUID } from 'node:crypto';
import { appendAudit } from '../audit/audit.ts';
import { STALE_EXPIRE_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { ApprovalRow } from './approvals.ts';

// Session 24: a card nobody answers. Pending past its deadline -> escalated (approvals.ts). Escalated and still unanswered:
// - the owner gets ONE email (title only, no values), never repeated for the same card;
// - after STALE_EXPIRE_DAYS it becomes "not done" (rejected by the system, with the reason). Never approved by time.
export interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }

/** Most important first: escalated before pending, then the nearest deadline. Used by the Inbox lists. */
export const rankApprovals = <T extends Pick<ApprovalRow, 'status' | 'deadline'>>(xs: T[]): T[] =>
  [...xs].sort((a, b) => Number(b.status === 'escalated') - Number(a.status === 'escalated') || +new Date(a.deadline) - +new Date(b.deadline));

export async function sweepStale(dal: TenantDal, mail?: Mailer, base = '', now = new Date()): Promise<{ emailed: number; expired: number }> {
  const out = { emailed: 0, expired: 0 };
  const audit = await dal.find<{ action: string; entity: string }>('audit_log');
  const done = new Set(audit.filter((e) => e.action === 'approval.urgent_emailed').map((e) => e.entity));
  const admins: string[] = [];
  for (const m of await dal.find<{ profile_id: string; role: string }>('memberships')) {
    if (m.role !== 'admin') continue;
    const [p] = await dal.find<{ email: string; status: string }>('profiles', { id: m.profile_id });
    if (p?.status === 'active') admins.push(p.email);
  }
  for (const ap of await dal.find<ApprovalRow & { escalated_at: Date | string | null }>('approvals', { status: 'escalated' })) {
    const entity = `approval:${ap.id}`;
    if (now.getTime() - +new Date(ap.escalated_at ?? ap.deadline) >= STALE_EXPIRE_DAYS * 86_400_000) {
      if (!(await dal.update('approvals', { status: 'rejected', decision: 'rejected', reason: `Nobody answered in ${STALE_EXPIRE_DAYS} days after it was overdue, so it was not done.`, decided_at: now.toISOString() }, { id: ap.id, status: 'escalated' }))) continue;
      await appendAudit(dal, { actor: 'system', action: 'approval.expired', entity, before: { status: 'escalated' }, after: { status: 'rejected', done: false }, source: ap.proposal.source.ref });
      const [msg] = await dal.find<{ thread_id: string | null }>('chat_messages', { approval_id: ap.id });
      if (msg?.thread_id) await dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: `Nobody answered "${ap.proposal.change.slice(0, 100)}" in time, so it was NOT done. Ask me again if you still want it.`, label: null, agent: 'admin', thread_id: msg.thread_id });
      out.expired++;
    } else if (mail && admins.length && !done.has(entity)) {
      await appendAudit(dal, { actor: 'system', action: 'approval.urgent_emailed', entity, after: { to: admins.length }, source: ap.proposal.source.ref }); // recorded first: a failed send is not repeated every minute
      for (const to of admins) await mail.send({ to, subject: 'Something is overdue and needs you', text: `Waiting for an answer: ${ap.proposal.change.slice(0, 120)}\n\nOpen: ${base}/inbox\n\nIf nobody answers in ${STALE_EXPIRE_DAYS} days it is NOT done.` }).catch(() => undefined);
      out.emailed++;
    }
  }
  return out;
}
