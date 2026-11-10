import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { AGENT_NAME, CAPABILITIES, type Agent } from '../agents/capabilities.ts';
import { connectorOf } from './places.ts';
import { pausedAgents } from '../agents/core.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';
import { webPageExecutor } from '../integrations/webpage.ts';
import { listCurrent } from '../memory/memory.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Definition } from './definition.ts';
import { startRun, type Executors } from './engine.ts';
import { mayRunAutomatically } from './usage.ts';

// New work starts the live workflow (Session 13G, founder 6 Nov 2026). When a message arrives, every live workflow that starts from
// email gets a chance: Jev says whether this message is the kind the workflow is for, and if it is, a real run starts. One run per
// workflow per conversation. If Jev is unsure or down nothing is started and nothing is guessed. The steps that read, look up, compare,
// work out and draft run for real; the rest are done by a person (an assisted step) or stop for one, exactly as the engine already
// does. Nothing is sent to anyone outside.
export interface DispatchDeps { jev: Jev; writer: Writer; st: Storage }
export interface Trigger { type: string; thread_key: string; document_id: string }

const system = (dal: TenantDal) => ({ dal, profileId: 'system:dispatch', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

export const MATCH: JevQuestion = {
  type: 'choice', instructions: 'Is this message the kind of thing this workflow is meant to handle?',
  criteria: { yes: 'Yes, this is what the workflow is for', no: 'No, it is something else' },
};

const excerpt = async (dal: TenantDal, st: Storage, documentId: string): Promise<string> => {
  const [doc] = await dal.find<{ type: string; file_path: string }>('source_documents', { id: documentId });
  if (!doc) return '';
  try { return sourceOf(doc, await readFile(join(st.root, doc.file_path))).text?.slice(0, 1500) ?? ''; } catch { return ''; }
};

const STEP_RULES = (agent: Agent) => `You are the ${AGENT_NAME[agent]}. ${CAPABILITIES[agent].does} You do one step of a business workflow. Do only what the step says, using only the inputs given. Be brief and plain. If the inputs do not contain what you need, say exactly what is missing. Never invent a figure, a name or a date.`;
const asText = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 3000);

// How the steps that can run by themselves do their work. Reading and writing text only: nothing here changes a record or contacts anyone.
export function productionExecutors(dal: TenantDal, d: DispatchDeps): Executors {
  const a = system(dal), jev = d.jev;
  const written = async ({ step, inputs }: { step: { label: string; agents?: Agent[] }; inputs: unknown[] }) => {
    const lead = step.agents?.[0] ?? 'builder';
    if ((await pausedAgents(a)).includes(lead)) throw new Error(`The ${AGENT_NAME[lead]} is paused, so this step waits for a person. An admin can turn it back on.`);
    return { output: await d.writer.write(STEP_RULES(lead), `Step: ${step.label}\n\nInputs:\n${inputs.map(asText).join('\n---\n') || '(none)'}`), modelCalls: 1 };
  };
  return {
    extract: async ({ trigger }) => {
      const t = trigger as Trigger;
      return { output: { source: `source_document:${t.document_id}`, text: await excerpt(dal, d.st, t.document_id) } };
    },
    lookup: async (c) => {
      if (connectorOf(c.step) === 'web_page') return webPageExecutor(a, { st: d.st, jev: d.jev })(c);
      // Saved facts that share words with the step. Whatever the privacy rules keep out is not there to find.
      const words = c.step.label.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      const hits = (await listCurrent(a, { type: 'fact' })).filter((f) => words.some((w) => [f.entity_key, f.field].join(' ').toLowerCase().includes(w))).slice(0, 10);
      return { output: hits.map((f) => `${f.entity_key} · ${f.field}: ${typeof f.value === 'string' ? f.value : JSON.stringify(f.value)} (${f.source_reference})`).join('\n') || 'Nothing saved matches.' };
    },
    decision: async (c) => {
      const q: JevQuestion = { type: 'choice', instructions: c.step.label, criteria: Object.fromEntries((c.step.branches ?? []).map((b, k) => [`path_${k}`, b.when])) };
      // The audit keeps the step, never the text that was read (it may be a customer's message).
      const d = await decide(a, jev, 'classification', q, { step: c.step.label, inputs: c.inputs.map(asText) }, { step: c.step.id });
      if (!d.ok) throw new Error('It could not tell which path to take, so a person decides.');
      return { output: { branch: Number(String(d.label).replace('path_', '')) } };
    },
    compare: written, compute: written, draft: written,
  };
}

export async function dispatchRuns(dal: TenantDal, trigger: Trigger, d: DispatchDeps, ex: Executors = productionExecutors(dal, d)): Promise<number> {
  if (!(await mayRunAutomatically(dal))) return 0; // the daily ceiling: nothing starts, mail is still read
  let started = 0;
  const text = await excerpt(dal, d.st, trigger.document_id);
  for (const wf of await dal.find<{ id: string; name: string; active_version_id: string | null }>('workflows')) {
    if (!wf.active_version_id) continue;
    const [v] = await dal.find<{ definition: Definition; status: string }>('workflow_versions', { id: wf.active_version_id });
    if (!v || v.status !== 'active' || v.definition.trigger.type !== trigger.type) continue;
    if ((await dal.find<{ trigger: { thread_key?: string } }>('runs', { workflow_version_id: wf.active_version_id })).some((r) => r.trigger.thread_key === trigger.thread_key)) continue; // one run per conversation
    const m = await decide(system(dal), d.jev, 'classification', MATCH, { workflow: v.definition.trigger.label, text }, { workflow: wf.id });
    if (!m.ok || m.label !== 'yes') {
      if (!m.ok) await appendAudit(dal, { actor: 'system:dispatch', action: 'dispatch.unsure', entity: `workflow:${wf.id}`, after: { reason: m.reason } }); // nothing is started on a guess
      continue;
    }
    try { await startRun(dal, wf.id, trigger, ex); started++; }
    catch (e) { await appendAudit(dal, { actor: 'system:dispatch', action: 'dispatch.failed', entity: `workflow:${wf.id}`, after: { reason: e instanceof Error ? e.message.slice(0, 200) : 'could not start' } }); }
  }
  return started;
}
