import { randomUUID } from 'node:crypto';
import { AccountError, type Actor, type STEP_TYPES } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { createApproval, createWorkflow } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { recordUsage } from '../memory/memory.ts';

// What every departmental agent shares (spec 6, 6.2). An agent reads, extracts, compares and drafts.
// It has no way to send: this folder imports no connector, no sender and no `markOutputSent`.
// Anything that would change a record or reach a person becomes an approval card, never an action.

export const AGENTS = ['ops', 'sales', 'admin', 'customer_service', 'marketing', 'strategy', 'research', 'builder'] as const;
export type Agent = (typeof AGENTS)[number];
export class AgentPausedError extends AccountError {}

export const AGENT_NAME: Record<Agent, string> = {
  ops: 'Ops agent', sales: 'Sales agent', admin: 'Admin agent', customer_service: 'Customer service agent', marketing: 'Marketing agent', strategy: 'Strategy agent', research: 'Research agent', builder: 'Builder agent',
};

// Model and prompt an output was made with; 'none' when no model was involved.
export interface Versions { model: string; prompt: string }
export const NONE: Versions = { model: 'none', prompt: 'none' };

// --- Pausing (spec 6.2): an admin (with MFA) can pause any agent at any time ---------------------

// The builder observer can be paused too; it owns no workflow, so it is not in AGENTS.
export type Pausable = Agent | 'observer';
export async function pausedAgents(a: Actor): Promise<Pausable[]> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { paused_agents?: Pausable[] };
  return s.paused_agents ?? [];
}

export async function setAgentPaused(a: Actor, agent: Pausable, paused: boolean): Promise<void> {
  if (agent !== 'observer' && !AGENTS.includes(agent)) throw new AccountError('unknown agent');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  const rest = (await pausedAgents(a)).filter((x) => x !== agent);
  await updateOrganisation(a, { settings: { ...settings, paused_agents: paused ? [...rest, agent] : rest } });
}

// Every agent function starts here. A paused agent does nothing and creates nothing.
// Returns the agent's own workflow, which holds its approval cards (created on first use).
export async function gate(a: Actor, agent: Agent): Promise<string> {
  if ((await pausedAgents(a)).includes(agent)) throw new AgentPausedError(`The ${AGENT_NAME[agent]} is paused. An admin can turn it back on.`);
  const wf = (await a.dal.find<{ id: string }>('workflows', { name: AGENT_NAME[agent] }))[0];
  return wf?.id ?? createWorkflow(a, AGENT_NAME[agent]);
}

// --- Output ----------------------------------------------------------------------------------

export interface Card {
  step: string; stepType: (typeof STEP_TYPES)[number];
  change: string; before: unknown; after: unknown;
  source: { type: string; ref: string; link: string };
  confidence: { score: number | 'pending'; reason: string };
  suggested_action: 'approve' | 'edit' | 'reject';
}

// Saves one draft output with its versions, records the memory items it used (current items only,
// refused otherwise), and, when a card is given, asks for approval. Returns the output id.
export async function emit(
  a: Actor, agent: Agent,
  o: { kind: string; content: unknown; v: Versions; memoryItemIds?: string[]; card?: Card; id?: string; outputType?: string },
) {
  const workflowId = await gate(a, agent);
  const id = o.id ?? randomUUID();
  const memory = o.memoryItemIds?.length ? await recordUsage(a, { type: o.outputType ?? o.kind, id }, o.memoryItemIds) : [];
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: workflowId });
  const approvalId = o.card && await createApproval(a.dal, {
    workflowId, workflowVersionId: wf?.active_version_id ?? undefined, step: o.card.step, stepType: o.card.stepType,
    createdBy: `agent:${agent}`, modelVersion: o.v.model, promptVersion: o.v.prompt,
    proposal: {
      change: o.card.change, before: o.card.before, after: o.card.after,
      source: o.card.source, confidence: o.card.confidence, suggested_action: o.card.suggested_action,
    },
  });
  await a.dal.insert('agent_outputs', {
    id, agent, kind: o.kind, content: o.content, model_version: o.v.model, prompt_version: o.v.prompt,
    workflow_id: workflowId, workflow_version_id: wf?.active_version_id ?? null, approval_id: approvalId ?? null, created_by: a.profileId,
  });
  await appendAudit(a.dal, {
    actor: `agent:${agent}`, action: 'agent.output', entity: `agent_output:${id}`, after: { kind: o.kind, approval_id: approvalId ?? null },
    model_version: o.v.model, prompt_version: o.v.prompt, workflow_version: wf?.active_version_id ?? undefined,
  });
  return { id, approvalId, memory };
}

export const listOutputs = (a: Actor, agent?: Agent) => a.dal.find('agent_outputs', agent ? { agent } : {});
