import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { createApproval, escalateOverdue, getApproval, delegate, approve } from '../approvals/approvals.ts';
import { rankApprovals, sweepStale } from '../approvals/stale.ts';
import { listAudit } from '../audit/audit.ts';
import { addMember, appDb, org } from './helpers.ts';

const prop = (c: string) => ({ change: c, before: null, after: { text: 'x' }, source: { type: 'test', ref: 'test:1', link: '/x' }, confidence: { score: 'pending' as const, reason: 'test' }, suggested_action: 'approve' as const });
const day = (n: number) => new Date(Date.now() + n * 86_400_000);

test('overdue card: one email, then "not done" after a week, never approved; delegate is audited; ranking puts escalated first', async () => {
  const db = await appDb();
  const { actor: admin, tenantId } = await org(db);
  const dal = admin.dal;
  const id = await createApproval(dal, { step: 's', proposal: prop('Send the reminder'), createdBy: 'agent:admin' });
  const later = await createApproval(dal, { step: 's', proposal: prop('Other'), createdBy: 'agent:admin', deadline: day(5) });
  const sent: string[] = [];
  const mail = { async send(m: { to: string; text: string }) { sent.push(m.to + m.text); } };
  expect(await sweepStale(dal, mail, 'https://x.test', day(0.5))).toEqual({ emailed: 0, expired: 0 }); // not overdue
  await escalateOverdue(dal, day(2));
  expect(await sweepStale(dal, mail, 'https://x.test', day(2))).toEqual({ emailed: 1, expired: 0 });
  expect(await sweepStale(dal, mail, 'https://x.test', day(3))).toEqual({ emailed: 0, expired: 0 }); // once, not again
  expect(sent).toHaveLength(1);
  expect(rankApprovals([await getApproval(dal, later), await getApproval(dal, id)])[0].id).toBe(id);
  await dal.insert('chat_messages', { id: crypto.randomUUID(), role: 'agent', author: null, content: 'Preview', label: null, agent: 'admin', thread_id: crypto.randomUUID(), approval_id: id });
  expect(await sweepStale(dal, mail, 'https://x.test', day(10))).toEqual({ emailed: 0, expired: 1 });
  const ap = await getApproval(dal, id);
  expect(ap.status).toBe('rejected');
  expect((await dal.find<{ content: string }>('chat_messages')).some((m) => m.content.includes('NOT done'))).toBe(true);
  expect((await listAudit(dal)).some((e) => e.action === 'approval.expired')).toBe(true);
  // second approver while the owner is away: audited as a delegation
  const m = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, m.token);
  await delegate(admin, emp.profileId, day(1));
  await approve(emp, later);
  const rows = await dal.find<{ id: string; via_delegation: string | null }>('approvals', { id: later });
  expect(rows[0].via_delegation).not.toBeNull();
  void tenantId;
});
