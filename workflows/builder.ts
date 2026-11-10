import { type Actor } from '../accounts/accounts.ts';
import { complete, modelName } from '../agents/llm.ts';
import { earlier, type Turn } from '../agents/writer.ts';
import { AGENT_NAME, AgentPausedError, emit, pausedAgents } from '../agents/core.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { activeGlossary } from '../extraction/glossary.ts';
import { digestText, evidenceCoverage, recordReviews, uncitedSteps, type Digest } from './evidence.ts';
import { MIN_EVIDENCE_COVERAGE, TARGET_EVIDENCE_COVERAGE } from '../config/asks.ts';
import { agentsFor, AGENTS, CAPABILITIES, type Agent } from '../agents/capabilities.ts';
import { connectorOf, INPUT_SOURCES, OUTPUT_CHANNELS } from './places.ts';
import { diagram, plan, plain, TRIGGERS, validateDefinition, type Definition } from './definition.ts';
import type { Jev } from '../decisions/jev.ts';
import { applyExecution, assignAgents } from './execution.ts';
import { createDraft, sandboxRun, validationContext, viewVersion, type RunResult } from './engine.ts';
import { STEP_TYPES } from '../accounts/accounts.ts';
import { stageList } from '../chat/clients.ts';

export const PROMPT_VERSION = 'builder-v1';

// The builder (creation path, spec 7.1). The model only drafts. It may ask one question; it never
// validates, activates or runs anything. Validation and the sandbox are ordinary code.
export interface DraftRequest {
  request: string; answer?: string; mayAsk: boolean;
  stepwise?: boolean; // built one message at a time, each message adding to what is there
  sendOff?: boolean; // sending to someone outside the business is switched off, so a send step would be refused
  history?: Turn[]; // earlier turns of the chat, so "just output it here" is read in context
  glossary: { term: string; meaning: string }[];
  stages?: string[]; // the business's client stages, from Settings, so a workflow follows the same line the team does
  current?: Definition; // when revising
  digest?: Digest; // drafting from what the business already does (Session 13C)
  uncited?: string[]; // second try: steps of the first draft that rested on nothing the business did
  problems?: string[]; // second try: why the first draft was refused by the checker, in the checker's plain words
}
// `evidence`: for each step id, the numbers of the digest lines it rests on.
export type DraftReply = { question: string } | { definition: unknown; evidence?: unknown };
type Req = { request: string; answer?: string; history?: Turn[]; digest?: Digest; jev?: Jev };
export interface Drafter { model: string; promptVersion: string; draft(req: DraftRequest): Promise<DraftReply> }

export type BuildResult =
  | { status: 'question'; question: string }
  | { status: 'unclear'; message: string }
  | { status: 'rejected'; problems: string[] }
  | { status: 'drafted'; workflowId: string; versionId: string; plan: ReturnType<typeof plan>; diagram: ReturnType<typeof diagram>; changes: string[] | null; testRun: RunResult };

// Call once with the request. If the result is a question, call again with the same request and the answer.
// A second question is never passed on: the builder says it could not tell what is wanted.
export async function buildWorkflow(a: Actor, drafter: Drafter, req: Req, stepwise = false): Promise<BuildResult> {
  return draftFrom(a, drafter, req, undefined, undefined, stepwise);
}

// A change to an existing workflow becomes a new draft version; the live version is untouched until it is approved.
export async function reviseWorkflow(a: Actor, drafter: Drafter, workflowId: string, req: Req, fromLatest = false): Promise<BuildResult> {
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: workflowId });
  const versions = await a.dal.find<{ id: string; version: number; definition: Definition }>('workflow_versions', { workflow_id: workflowId });
  const newest = [...versions].sort((x, y) => y.version - x.version)[0];
  // A workflow built message by message (fromLatest) adds to the latest version, even when it is not live yet. Any other change starts from what is live.
  const base = fromLatest ? newest : versions.find((v) => v.id === wf?.active_version_id) ?? newest;
  return draftFrom(a, drafter, req, workflowId, base?.definition, fromLatest);
}

// The model may suggest which helpers take a step, but who really does it is decided afterwards (Jev, then assignAgents). A suggestion that
// names a helper who cannot do that kind of step is dropped here instead of failing the whole draft; the checker still refuses it if it stays.
function dropWrongHelpers(def: unknown): unknown {
  const d = def as { steps?: unknown };
  if (!d || typeof d !== 'object' || !Array.isArray(d.steps)) return def;
  const steps = d.steps.map((s: unknown) => {
    const st = s as { type?: string; agents?: unknown; connector?: string; source?: string };
    if (!st || typeof st !== 'object' || !Array.isArray(st.agents) || !(STEP_TYPES as readonly string[]).includes(st.type as string)) return s;
    const can = agentsFor({ type: st.type as (typeof STEP_TYPES)[number], connector: connectorOf(st) });
    const keep = st.agents.filter((x) => can.includes(x as Agent));
    const rest: Record<string, unknown> = { ...st };
    delete rest.agents;
    return keep.length ? { ...rest, agents: keep } : rest;
  });
  return { ...d, steps };
}

async function draftFrom(a: Actor, drafter: Drafter, req: Req, workflowId?: string, current?: Definition, stepwise = false): Promise<BuildResult> {
  if ((await pausedAgents(a)).includes('builder')) throw new AgentPausedError(`The ${AGENT_NAME.builder} is paused. An admin can turn it back on.`); // a paused Builder drafts nothing
  const base = { ...req, stepwise, mayAsk: req.answer === undefined && !stepwise, sendOff: !(await validationContext(a.dal)).flags.third_party_send, glossary: await activeGlossary(a.dal), stages: await stageList(a), current, digest: req.digest };
  let reply = await drafter.draft(base);
  if ('question' in reply) {
    return req.answer === undefined && plain(reply.question, 300)
      ? { status: 'question', question: reply.question }
      : { status: 'unclear', message: 'I could not tell what you want this workflow to do. Please describe it again in a little more detail.' };
  }
  const ctx = await validationContext(a.dal);
  let v = validateDefinition(dropWrongHelpers(reply.definition), ctx);
  if (!v.ok) { // one more try, told exactly what was wrong; the checker still has the last word
    try {
      const again = await drafter.draft({ ...base, problems: v.problems });
      if (!('question' in again)) { reply = again; v = validateDefinition(dropWrongHelpers(again.definition), ctx); }
    } catch { /* the first refusal stands */ }
  }
  if (!v.ok) return { status: 'rejected', problems: v.problems };
  // Half is only the floor: more of the plan resting on what the business really did is better. Under the target the Builder gets one more
  // try, told which steps rest on nothing, and the better draft wins. It may drop those steps or cite real evidence; it may not invent.
  if (req.digest && 'evidence' in reply) {
    const cov = evidenceCoverage(v.def, reply.evidence, req.digest);
    if (cov < TARGET_EVIDENCE_COVERAGE) {
      try {
        const again = await drafter.draft({ ...base, uncited: uncitedSteps(v.def, reply.evidence, req.digest) });
        if (!('question' in again) && 'evidence' in again) {
          const v2 = validateDefinition(dropWrongHelpers(again.definition), ctx);
          if (v2.ok && evidenceCoverage(v2.def, again.evidence, req.digest) > cov) { reply = again; v = v2; }
        }
      } catch { /* the first draft stands */ }
    }
  }
  // Who does each step is decided by Jev, not by the model that drafted it (workflows/execution.ts). Without Jev nothing is re-decided.
  if (req.jev) { v = validateDefinition(await applyExecution(a, req.jev, v.def), ctx); if (!v.ok) return { status: 'rejected', problems: v.problems }; }
  // Every step is handled by at least one helper, and the Builder coordinates them all (agents/capabilities.ts).
  v = validateDefinition(await assignAgents(a, req.jev, v.def), ctx);
  if (!v.ok) return { status: 'rejected', problems: v.problems };
  // A plan drawn from the mail and documents must rest on them. If most steps cite nothing, it is not shown: no filler.
  if (req.digest && 'evidence' in reply && evidenceCoverage(v.def, reply.evidence, req.digest) < MIN_EVIDENCE_COVERAGE) {
    return { status: 'unclear', message: 'There is not enough in your mail and documents yet to draft this honestly. It will try again as more arrives.' };
  }
  workflowId ??= await createWorkflow(a, v.def.name);
  const meta = { modelVersion: drafter.model, promptVersion: drafter.promptVersion };
  const d = await createDraft(a.dal, workflowId, v.def, 'agent:builder', meta);
  const versionId = d.versionId!;
  if (req.digest) await recordReviews(a.dal, versionId, v.def, 'evidence' in reply ? reply.evidence : undefined, req.digest); // what each step rests on, and the first question
  await emit(a, 'builder', { kind: 'workflow_draft', v: { model: drafter.model, prompt: drafter.promptVersion }, content: { workflow_id: workflowId, version_id: versionId } });
  const view = await viewVersion(a.dal, versionId);
  return { status: 'drafted', workflowId, versionId, plan: view.plan, diagram: view.diagram, changes: view.changes, testRun: await sandboxRun(a.dal, versionId) };
}

const PROMPT = (r: DraftRequest) => `You turn a business request into a workflow definition. Reply with JSON only.
${r.mayAsk ? 'If the request is too unclear to build, reply {"question": "<one short plain-English question>"} instead. You may ask only one question.' : 'Do not ask a question. Build the best workflow you can from what you have.'}
Definition shape: {"name", "summary", "trigger": {"type", "label"}, "steps": [{"id", "type", "label", "inputs"?}]}.
Each step id is unique, lowercase, starts with a letter, and uses only letters, digits and hyphens (for example "find-contacts"; no underscores or spaces). "inputs" lists ids of earlier steps only.
Trigger types: ${TRIGGERS.join(', ')}.
A step may name the helpers that handle it, "agents": a list of up to three from ${AGENTS.join(', ')}. Name only helpers that can do that kind of step: ${AGENTS.map((x) => `${x} (${CAPABILITIES[x].does})`).join(' ')} Leave it out if unsure. Never plan a step no helper and no person could do with what they have.
Step types, and only these: ${STEP_TYPES.join(', ')}. Say where information comes from and goes to, using only these: a step may have "source" (extract: ${INPUT_SOURCES.extract!.join(' or ')}; lookup: ${INPUT_SOURCES.lookup!.join(' or ')}) and "channel" (notify: ${OUTPUT_CHANNELS.notify!.join(' or ')}; send: ${OUTPUT_CHANNELS.send!.join(' or ')}). Nothing else exists: no web search, no phone calls, no text messages, no social media. A lookup of a public page also needs params {site, path}. An approval is decided by ONE admin: never write that two or more people approve; if the person says so, make it one approval step and add a notify or note step naming who else should be told.
Flowchart steps, used only when the person describes them: "decision" has "branches": [{"when": "<plain condition>", "to": "<id of a LATER step>"}] (2 to 6). Steps run in the order listed unless a decision jumps ahead, so a path that must not run on into another path's steps finishes with an "end" step, or runs on to the step where the paths join; "wait" has "wait_minutes" (1 to 43200); "repeat" has "back_to" (id of an EARLIER step), "every_minutes", "max_times" (1 to 50, always set) and optionally "until" (plain condition to stop repeating); "subprocess" has "calls" (the exact name of another workflow); "end" stops the workflow; "note" is a comment for readers and does nothing. Every step must be reachable, and nothing may send or change a record on a path that skipped a request_approval step. A repeat that sends or changes something must have a request_approval step inside the loop. Anything that sends something out or changes a record must come after a request_approval step.
${r.sendOff ? 'Sending anything to someone outside the business is switched off, so never use a send step. Where the person says something is sent, use a draft step (a person reviews it) or a notify step instead.\n' : ''}${r.stepwise ? 'This workflow is built one message at a time. The Current workflow below is what has been built so far. Keep every step in it exactly as it is (same ids, labels and order) and add steps for what this message describes, in the order things happen. Change or remove a step only if the message asks. Add only what the message describes: no closing, wrap-up, record-keeping, review or notification step unless it asks for one. Never ask a question. The workflow is not finished until the person says so, so it is fine for it to stop in the middle. The trigger is the first thing that happens; a workflow needs at least one step, so if the message only gives the trigger, add one plain step that receives or reads it. Each label is one short plain phrase.\n' : ''}${r.digest ? `Evidence read from what this business already does (numbered lines, each with how many times it was seen):\n${digestText(r.digest)}\nDraft only steps this evidence supports, in the order things happen. Add a top-level "evidence" object that maps each step id to the numbers of the lines it rests on ([] if none). Do not ask a question.\n` : ''}Labels, name and summary are plain English for a business owner: no code, no field or system names.
Tenant glossary (local terms): ${JSON.stringify(r.glossary)}
${r.stages?.length ? `The business moves each client through these stages, in order: ${r.stages.join(' → ')}. When the request is about moving work along, name the stage a step belongs to in its label, using these names exactly, and keep steps in the order of the stages. Think about what the request really needs, and what comes before and after it, not only the words used.\n` : ''}${r.current ? `Current workflow (change it as asked): ${JSON.stringify(r.current)}\n` : ''}${r.history?.length ? `Earlier in this chat (the request may refer to it):\n${earlier(r.history)}\n` : ''}${r.problems?.length ? `Your last draft was refused by the checker for these reasons. Fix every one and reply with the whole corrected JSON: ${r.problems.join(' ')}
` : ''}${r.uncited?.length ? `Your last draft had steps that rest on nothing the business actually did: ${r.uncited.join(', ')}. Drop those steps, or cite the evidence lines they really rest on. Never invent evidence.
` : ''}Request: ${r.request}${r.answer ? `\nAnswer to your question: ${r.answer}` : ''}`;

// The real drafter: the OpenRouter model named in LLM_MODEL (see agents/llm.ts).
// ponytail: not exercised against the live API in this build (needs a key); tests use a stub.
export function llmDrafter(): Drafter {
  return {
    get model() { return modelName(); }, promptVersion: PROMPT_VERSION,
    async draft(req) {
      const json = (await complete({ user: PROMPT(req), maxTokens: 20000, strict: true, effort: 'low' })).match(/\{[\s\S]*\}/)?.[0];
      if (!json) throw new Error('builder drafter returned no definition');
      const { evidence, ...out } = JSON.parse(json) as Record<string, unknown>;
      return typeof out.question === 'string' ? { question: out.question } : { definition: out, evidence };
    },
  };
}
