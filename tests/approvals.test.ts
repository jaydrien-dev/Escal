import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import {
  approvalCard, approve, createApproval, delegate, edit, escalateOverdue, getApproval,
  reject, revokeDelegation, type NewApproval, type Proposal,
} from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { TenantDal } from '../tenancy/dal.ts';
import { addMember, appDb, asOwner, asApp, org } from './helpers.ts';

const NOW = new Date('2026-11-02T00:00:00Z');
const hours = (h: number) => new Date(NOW.getTime() + h * 3600000);
const actions = async (dal: TenantDal) => (await listAudit(dal)).map((e) => e.action);

const proposal = (): Proposal => ({
  change: 'Change the WIDGET-B price from 1,200 to 1,350 USD.',
  before: { price: 1200, currency: 'USD' },
  after: { price: 1350, currency: 'USD' },
  source: { type: 'email', ref: 'source_document:abc#line-4', link: '/sources/abc' },
  confidence: { score: 'pending', reason: 'Jev scoring arrives in Session 4.' },
  suggested_action: 'approve',
});

async function setup() {
  const db = await appDb();
  const { actor: admin, tenantId } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const item = (over: Partial<NewApproval> = {}): NewApproval => ({
    step: 's1', proposal: proposal(), deadline: hours(24),
    createdBy: 'agent:admin', modelVersion: 'test-model', promptVersion: 'p1', ...over,
  });
  return { db, admin, emp, empId: e.profileId, tenantId, item };
}

test('approve, reject, escalate and delegate each work and are audited', async () => {
  const { admin, emp, empId, item } = await setup();
  const dal = admin.dal;

  const a1 = await createApproval(dal, item(), NOW);
  await approve(admin, a1, 'looks right', NOW);
  expect((await getApproval(dal, a1)).status).toBe('approved');

  const a2 = await createApproval(dal, item(), NOW);
  await reject(admin, a2, 'wrong item', NOW);
  expect((await getApproval(dal, a2)).status).toBe('rejected');

  const a3 = await createApproval(dal, item(), NOW);
  expect(await escalateOverdue(dal, hours(23))).toEqual([]); // not overdue yet
  expect(await escalateOverdue(dal, hours(25))).toEqual([a3]);
  expect((await getApproval(dal, a3)).status).toBe('escalated'); // escalated, never auto-approved
  expect(await escalateOverdue(dal, hours(26))).toEqual([]); // only once

  const a4 = await createApproval(dal, item(), NOW);
  await expect(approve(emp, a4, undefined, NOW)).rejects.toThrow(/not allowed/);
  const d = await delegate(admin, empId, hours(2), NOW);
  await approve(emp, a4, undefined, hours(1));
  const [row] = await dal.find<{ via_delegation: string }>('approvals', { id: a4 });
  expect(row.via_delegation).toBe(d);

  const log = await listAudit(dal);
  const has = (action: string, entity: string) => log.some((e) => e.action === action && e.entity === entity);
  expect(has('approval.created', `approval:${a1}`)).toBe(true);
  expect(has('approval.approved', `approval:${a1}`)).toBe(true);
  expect(has('approval.rejected', `approval:${a2}`)).toBe(true);
  expect(has('approval.escalated', `approval:${a3}`)).toBe(true);
  expect(has('delegation.created', `delegation:${d}`)).toBe(true);
  expect(has('approval.approved', `approval:${a4}`)).toBe(true);
});

test('approval card payload matches the fields of spec 9.1', async () => {
  const { admin, item } = await setup();
  const id = await createApproval(admin.dal, item(), NOW);
  const card = await approvalCard(admin.dal, await getApproval(admin.dal, id));
  expect(card).toMatchInlineSnapshot(`
    {
      "after": {
        "currency": "USD",
        "price": 1350,
      },
      "before": {
        "currency": "USD",
        "price": 1200,
      },
      "change": "Change the WIDGET-B price from 1,200 to 1,350 USD.",
      "confidence": {
        "reason": "Jev scoring arrives in Session 4.",
        "score": "pending",
      },
      "deadline": "2026-11-03T00:00:00.000Z",
      "escalation_path": "admin",
      "source": {
        "link": "/sources/abc",
        "ref": "source_document:abc#line-4",
        "type": "email",
      },
      "step": {
        "id": "s1",
      },
      "suggested_action": "approve",
    }
  `);
  // Exactly the 9.1 fields: change, before/after, source, confidence, step, suggested action, deadline/escalation.
  expect(Object.keys(card).sort()).toEqual([
    'after', 'before', 'change', 'confidence', 'deadline', 'escalation_path', 'source', 'step', 'suggested_action',
  ]);
});

test('a proposal with a missing source, a missing field or an extra field is refused', async () => {
  const { admin, item } = await setup();
  const p = proposal();
  const bad = (x: unknown) => createApproval(admin.dal, item({ proposal: x as Proposal }), NOW);
  await expect(bad({ ...p, source: { ...p.source, ref: '' } })).rejects.toThrow(/source/);
  await expect(bad({ ...p, confidence: { score: 0.9, reason: '' } })).rejects.toThrow(/confidence/);
  await expect(bad({ ...p, extra: 1 })).rejects.toThrow(/exactly/);
  const noChange: Partial<Proposal> = { ...p };
  delete noChange.change;
  await expect(bad(noChange)).rejects.toThrow(/exactly/);
  await expect(createApproval(admin.dal, item({ deadline: hours(-1) }), NOW)).rejects.toThrow(/deadline/);
});

test('who may decide: admins, escalation targets, and not twice', async () => {
  const { admin, emp, empId, item } = await setup();
  const id = await createApproval(admin.dal, item(), NOW);
  await expect(approve(emp, id, undefined, NOW)).rejects.toThrow(/not allowed/);
  await approve(admin, id, undefined, NOW);
  await expect(approve(admin, id, undefined, NOW)).rejects.toThrow(/already decided/);
  await expect(reject(admin, id, undefined, NOW)).rejects.toThrow(/already decided/);

  const other = await createApproval(admin.dal, item({ escalateTo: empId }), NOW);
  await escalateOverdue(admin.dal, hours(25));
  await approve(emp, other, undefined, hours(25)); // escalated to this person
});

test('delegation ends on time and has sane bounds', async () => {
  const { admin, emp, empId, item } = await setup();
  await delegate(admin, empId, hours(2), NOW);
  const id = await createApproval(admin.dal, item(), NOW);
  await expect(approve(emp, id, undefined, hours(3))).rejects.toThrow(/not allowed/);
  await expect(delegate(admin, empId, hours(-1), NOW)).rejects.toThrow(/future/);
  await expect(delegate(emp, empId, hours(1), NOW)).rejects.toThrow(/yourself/);
});

test('every table has tenant_id, and another tenant cannot see or reference this one', async () => {
  const { db, admin, item } = await setup();
  await asOwner(db);
  const r = await db.query<{ table_name: string }>(`
    SELECT t.table_name FROM information_schema.tables t
    WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> 'tenants'
      AND NOT EXISTS (SELECT 1 FROM information_schema.columns c
        WHERE c.table_name = t.table_name AND c.table_schema = 'public' AND c.column_name = 'tenant_id')`);
  expect(r.rows).toEqual([]);
  await asApp(db);

  const id = await createApproval(admin.dal, item(), NOW);
  const { actor: other } = await org(db, 'b@y.test');
  expect(await other.dal.find('approvals')).toHaveLength(0);
  await expect(getApproval(other.dal, id)).rejects.toThrow(/no such approval/);
  await expect(approve(other, id, undefined, NOW)).rejects.toThrow(/no such approval/);
  // A card of this tenant cannot be written from another tenant's access.
  await expect(other.dal.insert('approvals', {
    id: randomUUID(), kind: 'change', step: 's', approval_id: id, proposal: proposal(), deadline: hours(1).toISOString(),
    escalate_to: 'admin', created_by: 'x',
  })).rejects.toThrow();
});

test('memory items keep a source and default to training-eligibility unknown; training tables are schema only', async () => {
  const { db, admin } = await setup();
  const base = { type: 'fact', trust_level: 'employee_provided', author: 'p1' };
  await expect(admin.dal.insert('memory_items', { id: randomUUID(), ...base, source_reference: '' })).rejects.toThrow();
  const id = randomUUID();
  await admin.dal.insert('memory_items', { id, ...base, source_reference: 'source_document:abc#p1', value: { price: 1 } });
  const [m] = await admin.dal.find<{ training_eligible: string; status: string; risk_tier: string | null }>('memory_items', { id });
  expect(m).toMatchObject({ training_eligible: 'unknown', status: 'current', risk_tier: null });
  await admin.dal.insert('memory_items', { id: randomUUID(), ...base, source_reference: 's', supersedes_id: id });
  // Nothing in the app can reach the training tables yet.
  await expect(db.query(`SELECT * FROM dataset_snapshots`)).rejects.toThrow(/permission denied/);
  await expect(db.query(`INSERT INTO model_registry (id, tenant_id, base_model, base_model_licence, status) VALUES ($1, $2, 'm', 'l', 'training')`,
    [randomUUID(), admin.dal.tenantId])).rejects.toThrow(/permission denied/);
  // Source documents are filed under the tenant.
  const doc = { id: randomUUID(), type: 'eml', content_hash: 'h1' };
  await expect(admin.dal.insert('source_documents', { ...doc, file_path: 'elsewhere/a.eml' })).rejects.toThrow();
  await admin.dal.insert('source_documents', { ...doc, file_path: `${admin.dal.tenantId}/a.eml` });
  await expect(admin.dal.insert('source_documents', { ...doc, id: randomUUID(), file_path: `${admin.dal.tenantId}/b.eml` })).rejects.toThrow(); // same hash
});

test('organisation settings are admin only and approval-rule changes are audited', async () => {
  const { admin, emp } = await setup();
  await expect(updateOrganisation(emp, { country: 'MY' })).rejects.toThrow(/admin only/);
  await expect(updateOrganisation(admin, { nope: 1 })).rejects.toThrow(/unknown organisation field/);
  await updateOrganisation(admin, { country: 'MY', languages: ['en', 'ms'] });
  await updateOrganisation(admin, { approval_rules: { margin_floor: 'TBD' } });
  expect(await getOrganisation(admin)).toMatchObject({ country: 'MY', languages: ['en', 'ms'], approval_rules: { margin_floor: 'TBD' } });
  const log = await actions(admin.dal);
  expect(log.filter((a) => a === 'org.updated')).toHaveLength(2);
  expect(log.filter((a) => a === 'approval_rules.changed')).toHaveLength(1);
});

test('edit approves with the approver value and keeps the original proposal', async () => {
  const { admin, emp, item } = await setup();
  const id = await createApproval(admin.dal, item(), NOW);
  await edit(admin, id, { price: 1300, currency: 'USD' }, 'agreed 1,300 by phone', NOW);
  const [row] = await admin.dal.find<{ status: string; edited_after: unknown; proposal: Proposal }>('approvals', { id });
  expect(row).toMatchObject({ status: 'approved', edited_after: { price: 1300, currency: 'USD' } });
  expect(row.proposal.after).toEqual({ price: 1350, currency: 'USD' });
  const e = (await listAudit(admin.dal)).find((x) => x.action === 'approval.edited');
  expect(e).toMatchObject({ entity: `approval:${id}`, actor: admin.profileId, after: { after: { price: 1300, currency: 'USD' } } });
  await expect(edit(admin, id, { price: 1 }, undefined, NOW)).rejects.toThrow(/already decided/);
  await expect(edit(emp, await createApproval(admin.dal, item(), NOW), { price: 1 }, undefined, NOW)).rejects.toThrow(/not allowed/);
});

test('a revoked delegation stops working; only the delegator or an admin can revoke', async () => {
  const { admin, emp, empId, item } = await setup();
  const d = await delegate(admin, empId, hours(5), NOW);
  const id = await createApproval(admin.dal, item(), NOW);
  await expect(revokeDelegation(emp, d, hours(1))).rejects.toThrow(/only the delegator or an admin/);
  await revokeDelegation(admin, d, hours(1));
  await revokeDelegation(admin, d, hours(1)); // second revoke is a no-op
  await expect(approve(emp, id, undefined, hours(2))).rejects.toThrow(/not allowed/);
  const log = (await listAudit(admin.dal)).filter((x) => x.action === 'delegation.revoked');
  expect(log).toHaveLength(1);
  // The delegator can also revoke their own.
  const d2 = await delegate(admin, empId, hours(5), NOW);
  await revokeDelegation(admin, d2, hours(1));
});

test('an approval without a deadline gets the default', async () => {
  const { admin, item } = await setup();
  const id = await createApproval(admin.dal, item({ deadline: undefined }), NOW);
  expect((await getApproval(admin.dal, id)).deadline).toEqual(hours(24));
});

