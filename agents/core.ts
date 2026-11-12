import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor, type STEP_TYPES } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { createApproval, createWorkflow } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { recordUsage } from '../memory/memory.ts';

// What every departmental agent shares (spec 6, 6.2). An agent reads, extracts, compares and drafts.
// It has no way to send: this folder imports no connector, no sender and no `markOutputSent`.
// Anything that would change a record or reach a person becomes an approval card, never an action.

// The roster and what each helper can do live in capabilities.ts. Six helpers (founder, 6 Nov 2026): the Builder also does the Ops work, sales and
// service are one helper, the old observer is gone, and every helper reads the whole business memory.
export { AGENTS, AGENT_NAME, type Agent } from './capabilities.ts';
import { AGENTS, AGENT_NAME, type Agent } from './capabilities.ts';
export class AgentPausedError extends AccountError {}

// The big red button (founder, 13 Nov 2026): everything that works on its own stops, at once, until an admin says go. What stops: the helpers' standing checks,
// jobs they start on their own, the one-minute sweeps, reading the mailboxes and files, the daily plan, standing orders and the order-to-cash chain. What does
// not: a person asking for something in the chat, and approving what is already waiting. Nothing is lost: it all picks up again on resume.
export async function allPaused(dal: { find<T>(table: string, where?: Record<string, unknown>): Promise<T[]> }): Promise<boolean> {
  const [o] = await dal.find<{ settings: { paused_all?: boolean } | null }>('organisations');
  return o?.settings?.paused_all === true;
}
export async function setAllPaused(a: Actor, on: boolean): Promise<void> {
  await requireAdmin(a);
  if ((await allPaused(a.dal)) === on) return;
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, paused_all: on } });
  await appendAudit(a.dal, { actor: a.profileId, action: on ? 'platform.paused' : 'platform.resumed', entity: `tenant:${a.dal.tenantId}`, after: { paused: on } });
}


// Model and prompt an output was made with; 'none' when no model was involved.
export interface Versions { model: string; prompt: string }
export const NONE: Versions = { model: 'none', prompt: 'none' };

// --- Pausing (spec 6.2): an admin (with MFA) can pause any agent at any time ---------------------

export type Pausable = Agent;
export async function pausedAgents(a: Actor): Promise<Pausable[]> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { paused_agents?: Pausable[] };
  return s.paused_agents ?? [];
}

export async function setAgentPaused(a: Actor, agent: Pausable, paused: boolean): Promise<void> {
  if (!AGENTS.includes(agent)) throw new AccountError('unknown agent');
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
