import { randomUUID } from 'node:crypto';
import { appendAudit } from '../audit/audit.ts';
import { AccountError, requireAdmin, type Actor } from './accounts.ts';

const FIELDS = ['country', 'plan', 'languages', 'settings', 'approval_rules', 'dpa_status'];
type Org = Record<string, unknown> & { id: string };

export async function getOrganisation(a: Actor): Promise<Org | undefined> {
  return (await a.dal.find<Org>('organisations'))[0];
}

// Admin only. Approval-rule changes get their own audit event (spec 9A.3.8).
export async function updateOrganisation(a: Actor, patch: Record<string, unknown>): Promise<void> {
  await requireAdmin(a);
  const keys = Object.keys(patch);
  const bad = keys.find((k) => !FIELDS.includes(k));
  if (bad) throw new AccountError(`unknown organisation field ${bad}`);
  const cur = await getOrganisation(a);
  const before = Object.fromEntries(keys.map((k) => [k, cur?.[k] ?? null]));
  if (cur) await a.dal.update('organisations', patch, { id: cur.id });
  else await a.dal.insert('organisations', { id: randomUUID(), ...patch });
  await appendAudit(a.dal, { actor: a.profileId, action: 'org.updated', entity: `tenant:${a.dal.tenantId}`, before, after: patch });
  if (keys.includes('approval_rules')) {
    await appendAudit(a.dal, {
      actor: a.profileId, action: 'approval_rules.changed', entity: `tenant:${a.dal.tenantId}`,
      before: before.approval_rules, after: patch.approval_rules,
    });
  }
}
