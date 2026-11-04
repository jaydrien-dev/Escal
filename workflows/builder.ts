import { type Actor } from '../accounts/accounts.ts';
import { earlier, type Turn } from '../agents/writer.ts';
import { AGENT_NAME, AgentPausedError, emit, pausedAgents } from '../agents/core.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { activeGlossary } from '../extraction/glossary.ts';
import { diagram, plan, plain, TRIGGERS, validateDefinition, type Definition } from './definition.ts';
import { createDraft, sandboxRun, validationContext, viewVersion, type RunResult } from './engine.ts';
import { STEP_TYPES } from '../accounts/accounts.ts';

export const MODEL = 'claude-sonnet-5-5'; // the only generation model (CLAUDE.md)
export const PROMPT_VERSION = 'builder-v1';

// The builder (creation path, spec 7.1). The model only drafts. It may ask one question; it never
// validates, activates or runs anything. Validation and the sandbox are ordinary code.
export interface DraftRequest {
  request: string; answer?: string; mayAsk: boolean;
  history?: Turn[]; // earlier turns of the chat, so "just output it here" is read in context
  glossary: { term: string; meaning: string }[];
  current?: Definition; // when revising
}
export type DraftReply = { question: string } | { definition: unknown };
export interface Drafter { model: string; promptVersion: string; draft(req: DraftRequest): Promise<DraftReply> }

export type BuildResult =
  | { status: 'question'; question: string }
  | { status: 'unclear'; message: string }
  | { status: 'rejected'; problems: string[] }
  | { status: 'drafted'; workflowId: string; versionId: string; plan: ReturnType<typeof plan>; diagram: ReturnType<typeof diagram>; changes: string[] | null; testRun: RunResult };

// Call once with the request. If the result is a question, call again with the same request and the answer.
// A second question is never passed on: the builder says it could not tell what is wanted.
export async function buildWorkflow(a: Actor, drafter: Drafter, req: { request: string; answer?: string; history?: Turn[] }): Promise<BuildResult> {
  return draftFrom(a, drafter, req);
}

// A change to an existing workflow becomes a new draft version; the live version is untouched until it is approved.
export async function reviseWorkflow(a: Actor, drafter: Drafter, workflowId: string, req: { request: string; answer?: string }): Promise<BuildResult> {
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: workflowId });
  const versions = await a.dal.find<{ id: string; version: number; definition: Definition }>('workflow_versions', { workflow_id: workflowId });
  const base = versions.find((v) => v.id === wf?.active_version_id) ?? versions.sort((x, y) => y.version - x.version)[0];
  return draftFrom(a, drafter, req, workflowId, base?.definition);
}

async function draftFrom(a: Actor, drafter: Drafter, req: { request: string; answer?: string; history?: Turn[] },workflowId?: string, current?: Definition): Promise<BuildResult> {
  if ((await pausedAgents(a)).includes('builder')) throw new AgentPausedError(`The ${AGENT_NAME.builder} is paused. An admin can turn it back on.`); // a paused Builder drafts nothing
  const reply = await drafter.draft({ ...req, mayAsk: req.answer === undefined, glossary: await activeGlossary(a.dal), current });
  if ('question' in reply) {
    return req.answer === undefined && plain(reply.question, 300)
      ? { status: 'question', question: reply.question }
      : { status: 'unclear', message: 'I could not tell what you want this workflow to do. Please describe it again in a little more detail.' };
  }
  const v = validateDefinition(reply.definition, await validationContext(a.dal));
  if (!v.ok) return { status: 'rejected', problems: v.problems };
  workflowId ??= await createWorkflow(a, v.def.name);
  const meta = { modelVersion: drafter.model, promptVersion: drafter.promptVersion };
  const d = await createDraft(a.dal, workflowId, v.def, 'agent:builder', meta);
  const versionId = d.versionId!;
  await emit(a, 'builder', { kind: 'workflow_draft', v: { model: drafter.model, prompt: drafter.promptVersion }, content: { workflow_id: workflowId, version_id: versionId } });
  const view = await viewVersion(a.dal, versionId);
  return { status: 'drafted', workflowId, versionId, plan: view.plan, diagram: view.diagram, changes: view.changes, testRun: await sandboxRun(a.dal, versionId) };
}

const PROMPT = (r: DraftRequest) => `You turn a business request into a workflow definition. Reply with JSON only.
${r.mayAsk ? 'If the request is too unclear to build, reply {"question": "<one short plain-English question>"} instead. You may ask only one question.' : 'Do not ask a question. Build the best workflow you can from what you have.'}
Definition shape: {"name", "summary", "trigger": {"type", "label"}, "steps": [{"id", "type", "label", "inputs"?}]}.
Each step id is unique, lowercase, starts with a letter, and uses only letters, digits and hyphens (for example "find-contacts"; no underscores or spaces). "inputs" lists ids of earlier steps only.
Trigger types: ${TRIGGERS.join(', ')}.
Step types, and only these: ${STEP_TYPES.join(', ')}. Anything that sends something out or changes a record must come after a request_approval step.
Labels, name and summary are plain English for a business owner: no code, no field or system names.
Tenant glossary (local terms): ${JSON.stringify(r.glossary)}
${r.current ? `Current workflow (change it as asked): ${JSON.stringify(r.current)}\n` : ''}${r.history?.length ? `Earlier in this chat (the request may refer to it):\n${earlier(r.history)}\n` : ''}Request: ${r.request}${r.answer ? `\nAnswer to your question: ${r.answer}` : ''}`;

// The real drafter: claude-sonnet-5-5 over the Messages API (no SDK, no new dependency).
// ponytail: not exercised against the live API in this build (needs a key); tests use a stub.
export function claudeDrafter(apiKey = process.env.ANTHROPIC_API_KEY): Drafter {
  return {
    model: MODEL, promptVersion: PROMPT_VERSION,
    async draft(req) {
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 4096, messages: [{ role: 'user', content: PROMPT(req) }] }),
      });
      if (!res.ok) throw new Error(`builder drafter failed: HTTP ${res.status}`);
      const body = (await res.json()) as { content: { type: string; text?: string }[] };
      const json = (body.content.find((c) => c.type === 'text')?.text ?? '').match(/\{[\s\S]*\}/)?.[0];
      if (!json) throw new Error('builder drafter returned no definition');
      const out = JSON.parse(json) as Record<string, unknown>;
      return typeof out.question === 'string' ? { question: out.question } : { definition: out };
    },
  };
}
