import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approve, createWorkflow } from '../approvals/approvals.ts';
import { appendAudit, listAudit } from '../audit/audit.ts';
import { appDb, org } from '../tests/helpers.ts';
import { createDraft, requestWorkflowActivation, rollback, sandboxRun, startRun, type Executors } from '../workflows/engine.ts';
import type { Definition } from '../workflows/definition.ts';

// Rollback drill (spec 17.2): approval, audit and rollback checked together, on synthetic data only.
// npm run drill -- --write   records the result in docs/runbook/rollback-drill.md
const def = (steps = 8): Definition => ({
  name: 'Drill workflow', summary: 'Made-up workflow used only for the rollback drill.',
  trigger: { type: 'price_change', label: 'A price changes' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the message' }, { id: 's2', type: 'lookup', label: 'Find the record' },
    { id: 's3', type: 'compare', label: 'Compare', inputs: ['s1', 's2'] }, { id: 's4', type: 'draft', label: 'Draft the update' },
    { id: 's5', type: 'request_approval', label: 'Check with you' }, { id: 's6', type: 'update_record', label: 'Update the record' },
    { id: 's7', type: 'notify', label: 'Tell you' }, { id: 's8', type: 'log', label: 'Keep a record' },
  ].slice(0, steps) as Definition['steps'],
});
const exec: Executors = {
  extract: async () => ({ output: 'x' }), lookup: async () => ({ output: 'x' }), compare: async () => ({ output: 'x' }),
  draft: async () => ({ output: 'x' }), update_record: async () => ({ output: 'x' }), notify: async () => ({ output: 'x' }),
};

export async function drill(): Promise<{ lines: string[]; failed: string[] }> {
  const lines: string[] = [], failed: string[] = [];
  const check = (name: string, pass: boolean, detail = '') => { lines.push(`- [${pass ? 'x' : ' '}] ${name}${detail ? `: ${detail}` : ''}`); if (!pass) failed.push(name); };
  const db = await appDb();
  const { actor: admin, tenantId } = await org(db, 'drill-admin@x.test');
  const other = await org(db, 'drill-other@x.test');

  const wf = await createWorkflow(admin, 'Drill workflow');
  const turnOn = async (steps: number) => {
    const d = await createDraft(admin.dal, wf, def(steps), 'agent:builder');
    await sandboxRun(admin.dal, d.versionId!);
    await approve(admin, await requestWorkflowActivation(admin, d.versionId!));
    return d.versionId!;
  };
  const v1 = await turnOn(8), v2 = await turnOn(7);
  const active = async () => (await admin.dal.find<{ active_version_id: string }>('workflows', { id: wf }))[0].active_version_id;
  check('Version 2 is live after an admin approved it', (await active()) === v2);

  const run = await startRun(admin.dal, wf, { type: 'price_change' }, exec);
  const before = { audit: (await listAudit(admin.dal)).length, approvals: (await admin.dal.find('approvals')).length, otherAudit: (await listAudit(other.actor.dal)).length };
  await appendAudit(admin.dal, { actor: admin.profileId, action: 'drill.started', entity: `tenant:${tenantId}` });

  await rollback(admin, wf);
  check('One-step rollback makes version 1 live again', (await active()) === v1);
  const status = async (id: string) => (await admin.dal.find<{ status: string }>('workflow_versions', { id }))[0].status;
  check('Both versions are kept (v1 active, v2 retired)', (await status(v1)) === 'active' && (await status(v2)) === 'retired');
  check('Rollback is in the audit log', (await listAudit(admin.dal)).some((e) => (e as { action: string }).action === 'workflow.rolled_back'));
  check('Audit log lost nothing (entries only grew)', (await listAudit(admin.dal)).length > before.audit);
  check('Approvals lost nothing', (await admin.dal.find('approvals')).length >= before.approvals);
  check('The run started before rollback is still on record', (await admin.dal.find('runs', { id: run.runId })).length === 1);
  const again = await startRun(admin.dal, wf, { type: 'price_change' }, exec);
  check('The restored version runs and still waits for approval', again.status === 'waiting_approval');
  check('Another organisation was not touched', (await listAudit(other.actor.dal)).length === before.otherAudit);
  const edit = await db.query(`UPDATE audit_log SET action = 'x' WHERE tenant_id = $1`, [tenantId]).then(() => false, () => true);
  check('The audit log still refuses edits after rollback', edit);
  return { lines, failed };
}

if (process.argv[1] === import.meta.filename) {
  const { lines, failed } = await drill();
  console.log(lines.join('\n'));
  if (process.argv.includes('--write')) {
    const out = join(import.meta.dirname, '..', 'docs', 'runbook', 'rollback-drill.md');
    writeFileSync(out, [
      '# Rollback drill', '',
      `- Run: ${new Date().toISOString()}`,
      '- Where: **local, in-process database with synthetic data. This is NOT a staging environment.** No staging environment exists yet (see handoff S14, question 1). Repeat this drill there before ticking the Stage B rollback gate.',
      '- Command: `npm run drill -- --write` (code: `ops/rollback-drill.ts`, also run by `tests/release.test.ts`)',
      `- Result: ${failed.length ? 'FAILED' : 'all checks passed'}`, '', ...lines, '',
    ].join('\n'));
  }
  process.exit(failed.length ? 1 : 0);
}
