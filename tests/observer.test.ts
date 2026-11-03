import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { AgentPausedError, setAgentPaused } from '../agents/core.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import { approve, createApproval, createWorkflow, edit } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem, approveItem, correct } from '../memory/memory.ts';
import { acceptObservation, dismissObservation, observe, setObserverLevels } from '../observer/observer.ts';
import type { Drafter } from '../workflows/builder.ts';
import { createDraft, requestWorkflowActivation, sandboxRun, startRun } from '../workflows/engine.ts';
import { addMember, appDb, org } from './helpers.ts';

const DEF = {
  name: 'Check prices', summary: 'Read a price and ask for a check.', trigger: { type: 'price_change', label: 'A supplier changes a price' },
  steps: [{ id: 's1', type: 'extract', label: 'Read the new price' }, { id: 's2', type: 'request_approval', label: 'Check it with you' }],
};
const FIXED = { ...DEF, steps: [DEF.steps[0], { id: 's1b', type: 'lookup', label: 'Look up the last price' }, DEF.steps[1]] };

// Stands in for the builder's model: always proposes FIXED, and remembers what it was asked.
function drafter(): Drafter & { requests: string[] } {
  const requests: string[] = [];
  return { model: 'claude-sonnet-5-5', promptVersion: 'test-obs', requests, async draft(r) { requests.push(r.request); return { definition: FIXED }; } };
}
const jev: Jev = {
  threshold: 0.7,
  client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95, probabilities: { general: 0.95 } } } }; } },
};

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, emp: await authenticate(db, e.token) };
}
type S = Awaited<ReturnType<typeof setup>>;

const liveWorkflow = async (s: S) => {
  const id = await createWorkflow(s.admin, 'Price check');
  const r = await createDraft(s.admin.dal, id, DEF, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(s.admin.dal, r.versionId!);
  await approve(s.admin, await requestWorkflowActivation(s.admin, r.versionId!));
  return { id, v1: r.versionId! };
};
const card = (change = 'A change') => ({ change, before: null, after: 'x', source: { type: 'test', ref: 'test:1', link: '/t' }, confidence: { score: 'pending' as const, reason: 'test' }, suggested_action: 'approve' as const });
const newCard = (s: S, wf: string, createdBy = 'agent:test', score: number | 'pending' = 'pending') =>
  createApproval(s.admin.dal, { workflowId: wf, step: 'draft_it', stepType: 'draft', createdBy, proposal: { ...card(), confidence: { score, reason: 'test' } } });
const failing = { extract: async () => { throw new Error('the supplier file could not be read'); } };
const versions = (s: S, wf: string) => s.admin.dal.find<{ id: string; version: number; status: string }>('workflow_versions', { workflow_id: wf });
const audited = async (s: S, ids: string[]) => {
  const log = await listAudit(s.admin.dal) as { action: string; entity: string; actor: string }[];
  for (const id of ids) expect(log.some((e) => e.action === 'observation.raised' && e.entity === `observation:${id}` && e.actor === 'agent:observer')).toBe(true);
};

test('a seeded failure produces an explanation and a draft fix; the live version is unchanged until the fix is approved', async () => {
  const s = await setup();
  const { id: wf, v1 } = await liveWorkflow(s);
  await setObserverLevels(s.admin, { repeated_failures: 2 });
  await startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  const d = drafter();
  expect((await observe(s.admin, d)).raised).toHaveLength(0); // one failure is not a pattern yet

  await startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  const { raised } = await observe(s.admin, d);
  expect(raised).toHaveLength(1);
  const [o] = raised;
  expect(o.type).toBe('repeated_failure');
  expect(o.explanation).toContain('"Price check" has stopped 2 times in a row at the step "Read the new price"');
  expect(o.explanation).toContain('the supplier file could not be read');
  expect(d.requests).toHaveLength(1);
  await audited(s, [o.id]);

  // The fix is a new draft; the live version and the workflow's pointer are exactly as they were.
  const vs = await versions(s, wf);
  expect(vs).toHaveLength(2);
  expect(vs.find((v) => v.id === v1)!.status).toBe('active');
  expect(vs.find((v) => v.id === o.fix!.version_id)).toMatchObject({ version: 2, status: 'draft' });
  expect((await s.admin.dal.find<{ active_version_id: string }>('workflows', { id: wf }))[0].active_version_id).toBe(v1);

  // Nothing new happened, so a second scan says nothing.
  expect((await observe(s.admin, d)).raised).toHaveLength(0);

  // An employee puts the fix forward; it stays a draft until an admin approves the activation.
  const approvalId = (await acceptObservation(s.emp, o.id))!;
  expect((await versions(s, wf)).find((v) => v.id === o.fix!.version_id)!.status).toBe('draft');
  expect((await s.admin.dal.find<{ active_version_id: string }>('workflows', { id: wf }))[0].active_version_id).toBe(v1);
  await expect(approve(s.emp, approvalId)).rejects.toThrow();
  await approve(s.admin, approvalId);
  expect((await s.admin.dal.find<{ active_version_id: string }>('workflows', { id: wf }))[0].active_version_id).toBe(o.fix!.version_id);
  expect((await s.admin.dal.find<{ status: string }>('observations', { id: o.id }))[0].status).toBe('accepted');
});

test('a failure after a dismissed observation is reported only when there are new failures', async () => {
  const s = await setup();
  const { id: wf } = await liveWorkflow(s);
  await setObserverLevels(s.admin, { repeated_failures: 2 });
  for (let i = 0; i < 2; i++) await startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  const d = drafter();
  const [o] = (await observe(s.admin, d)).raised;
  await dismissObservation(s.admin, o.id, 'known problem');
  expect((await observe(s.admin, d)).raised).toHaveLength(0);
  await expect(dismissObservation(s.admin, o.id)).rejects.toThrow(); // already decided
  for (let i = 0; i < 2; i++) await startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  expect((await observe(s.admin, d)).raised).toHaveLength(1);
});

test('the default is 2 failures in a row: a good run in between breaks the row', async () => {
  const s = await setup();
  const { id: wf, v1 } = await liveWorkflow(s);
  const fail = () => startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  await fail();
  await s.admin.dal.insert('runs', { id: randomUUID(), workflow_version_id: v1, trigger: { type: 'price_change' }, status: 'closed', sandbox: false });
  await fail();
  expect((await observe(s.admin, drafter())).raised).toHaveLength(0); // 2 failures, but not in a row
  await fail();
  const { raised } = await observe(s.admin, drafter());
  expect(raised).toHaveLength(1);
  expect(raised[0].explanation).toContain('stopped 2 times in a row');
});

test('the heavy-edit detector fires on a synthetic fixture', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Reply drafts');
  await setObserverLevels(s.admin, { edit_rate: 0.5, min_sample: 4 });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await newCard(s, wf));
  for (const [i, id] of ids.entries()) await (i < 3 ? edit(s.admin, id, { value: 'a better value' }) : approve(s.admin, id));
  const { raised, notSet } = await observe(s.admin, drafter());
  expect(notSet).toEqual(['low-confidence results', 'margin threshold', 'correction rate']);
  expect(raised).toHaveLength(1);
  expect(raised[0].type).toBe('heavy_editing');
  expect(raised[0].explanation).toContain('3 of 5 decisions on "Reply drafts" (60%)');
  expect(raised[0].fix).toBeNull(); // not a builder-made workflow, so there is no version to draft against
  await audited(s, [raised[0].id]);
});

test('light editing, or too small a sample, does not fire', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Reply drafts');
  await setObserverLevels(s.admin, { edit_rate: 0.5, min_sample: 4 });
  const ids = [await newCard(s, wf), await newCard(s, wf), await newCard(s, wf)];
  for (const id of ids) await edit(s.admin, id, { value: 'changed' });
  expect((await observe(s.admin, drafter())).raised).toHaveLength(0); // 100% edited, but only 3 decisions
  for (let i = 0; i < 4; i++) await approve(s.admin, await newCard(s, wf));
  expect((await observe(s.admin, drafter())).raised).toHaveLength(0); // 3 of 7 = 43%, under the 50% level
});

const addFact = async (s: S, k: string) => {
  const r = await addItem(s.admin, jev, { type: 'fact', entityKey: `supplier-${k}/item`, field: 'lead_time', value: 10, sourceReference: 'source_document:t#line 1' });
  await approveItem(s.admin, r.inboxId!);
  return r.id;
};

test('the rising correction-rate alert fires on a synthetic fixture, and not on a steady rate', async () => {
  const s = await setup();
  await setObserverLevels(s.admin, { correction_rate: 0.5, min_sample: 4 });
  const item: string[] = [];
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) item.push(await addFact(s, k)); // four earlier facts, then the latest four
  await correct(s.admin, jev, item[4], { value: 12, reason: 'wrong_value' });
  expect((await observe(s.admin, drafter())).raised).toHaveLength(0); // 1 of the latest 4
  await correct(s.admin, jev, item[5], { value: 14, reason: 'outdated' });
  const { raised } = await observe(s.admin, drafter());
  expect(raised).toHaveLength(1);
  expect(raised[0]).toMatchObject({ type: 'correction_rate' });
  expect(raised[0].explanation).toContain('"lead_time" value in 2 of the latest 4 recorded facts (50%), up from 0% before');
  await audited(s, [raised[0].id]);

  // Every fact corrected, earlier and now: a high rate, but not rising.
  const t = await setup();
  await setObserverLevels(t.admin, { correction_rate: 0.5, min_sample: 2 });
  for (const k of ['a', 'b', 'c', 'd']) await correct(t.admin, jev, await addFact(t, k), { value: 11, reason: 'wrong_value' });
  expect((await observe(t.admin, drafter())).raised).toHaveLength(0);
});

test('an admin can pause the observer; a paused observer records nothing', async () => {
  const s = await setup();
  await s.admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'mail', status: 'error' });
  await expect(setAgentPaused(s.emp, 'observer', true)).rejects.toThrow();
  await setAgentPaused(s.admin, 'observer', true);
  await expect(observe(s.admin, drafter())).rejects.toBeInstanceOf(AgentPausedError);
  expect(await s.admin.dal.find('observations')).toHaveLength(0);
  await setAgentPaused(s.admin, 'observer', false);
  expect((await observe(s.admin, drafter())).raised).toHaveLength(1);
});

test('margin, late approvals, connector problems and low-confidence results are reported', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Sorting');
  await setMarginThreshold(s.admin, 0.2);
  await setObserverLevels(s.admin, { low_confidence: 2 });
  const client = randomUUID();
  await s.admin.dal.insert('counterparties', { id: client, type: 'client', name: 'Client One' });
  await s.admin.dal.insert('quotes', { id: randomUUID(), client_id: client, items: [], margin: 0.05 });
  await s.admin.dal.insert('quotes', { id: randomUUID(), client_id: client, items: [], margin: 0.5 });
  await s.admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'mail', status: 'error' });
  await s.admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'storage', status: 'revoked' });
  await s.admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'calendar', status: 'connected' });
  await newCard(s, wf, 'system:jev', 0.55);
  await newCard(s, wf, 'system:jev', 0.6);
  await newCard(s, wf, 'system:jev', 'pending'); // Jev was down: not a low-confidence result

  const soon = new Date();
  const { raised } = await observe(s.admin, drafter(), soon);
  expect(raised.map((o) => o.type).sort()).toEqual(['connector_problem', 'connector_problem', 'low_confidence', 'margin_below_threshold']);
  expect(raised.find((o) => o.type === 'margin_below_threshold')!.explanation).toContain('1 open quote(s) are below your margin threshold of 20%');
  expect(raised.find((o) => o.type === 'low_confidence')!.explanation).toContain('2 times');

  // Two days on, the three undecided cards are late.
  const later = await observe(s.admin, drafter(), new Date(soon.getTime() + 48 * 3600000));
  expect(later.raised.map((o) => o.type)).toEqual(['approval_overdue']);
  expect(later.raised[0].explanation).toContain('3 approval(s) for "Sorting" are waiting past their deadline');
  await audited(s, [...raised, ...later.raised].map((o) => o.id));
});

test('a level that is not set means that check does not run, and the scan says so', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Sorting');
  for (let i = 0; i < 6; i++) await approve(s.admin, await newCard(s, wf, 'system:jev', 0.5));
  const { raised, notSet } = await observe(s.admin, drafter());
  expect(raised).toHaveLength(0);
  expect(notSet).toEqual(['low-confidence results', 'margin threshold', 'minimum sample', 'correction rate']);
});

test('only an admin sets the levels, and a level must make sense', async () => {
  const s = await setup();
  await expect(setObserverLevels(s.emp, { edit_rate: 0.5 })).rejects.toThrow();
  await expect(setObserverLevels(s.admin, { edit_rate: 0 })).rejects.toThrow();
  await expect(setObserverLevels(s.admin, { edit_rate: 1.5 })).rejects.toThrow();
  await expect(setObserverLevels(s.admin, { repeated_failures: 2.5 })).rejects.toThrow();
  await expect(setObserverLevels(s.admin, { min_sample: 0 })).rejects.toThrow();
  await setObserverLevels(s.admin, { edit_rate: 0.4, min_sample: 5 });
  await setObserverLevels(s.admin, { edit_rate: null });
  expect(await s.admin.dal.find('audit_log', { action: 'org.updated' })).not.toHaveLength(0);
});

test('an organisation sees only its own observations', async () => {
  const s = await setup();
  const other = await org(s.db, 'b@x.test');
  await s.admin.dal.insert('integration_connections', { id: randomUUID(), provider: 'mail', status: 'error' });
  expect((await observe(other.actor, drafter())).raised).toHaveLength(0);
  expect((await observe(s.admin, drafter())).raised).toHaveLength(1);
  expect(await other.actor.dal.find('observations')).toHaveLength(0);
});

test('a fix the builder cannot draft is reported without a fix', async () => {
  const s = await setup();
  const { id: wf } = await liveWorkflow(s);
  await setObserverLevels(s.admin, { repeated_failures: 1 });
  await startRun(s.admin.dal, wf, { type: 'price_change' }, failing);
  const bad: Drafter = { model: 'claude-sonnet-5-5', promptVersion: 't', async draft() { return { definition: { name: 'x', steps: [{ type: 'run_code' }] } }; } };
  const { raised } = await observe(s.admin, bad);
  expect(raised[0].fix).toBeNull();
  expect(raised[0].explanation).toContain('No draft fix could be made automatically.');
  expect(await versions(s, wf)).toHaveLength(1);
});

test('the observer has no way to act: it never activates, sends or imports a connector', () => {
  const src = readFileSync(new URL('../observer/observer.ts', import.meta.url), 'utf8');
  expect(src).not.toMatch(/fetch\(|integrations\/|markOutputSent|requestModeChange|setDryRun|rollback|startRun|\.update\('workflow/);
  // The one approval it asks for is an activation, which an admin must still decide.
  expect(src.match(/requestWorkflowActivation/g)).toHaveLength(2); // import + the single call in acceptObservation
});
