import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { getArtifact } from '../artifacts/artifacts.ts';
import { getOrganisation } from '../accounts/organisation.ts';
import { bizThreadId, currentPlan, DIRECTION_STEP, isSection, SECTION_KEYS, SECTIONS, saveSection, stageOf, switchToSurprise } from '../plan/plan.ts';
import { surpriseGoal } from '../strategy/surprise.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import { emit, NONE } from './core.ts';
import type { ToolSpec } from './llm.ts';
import type { Ctx, Tool } from './team.ts';

// The tools that keep "My business" (plan/plan.ts). A helper writes a part of the plan from what the person SAID or from a record it READ; the platform checks each quote against the chat itself, so a part of the
// plan can never rest on words nobody wrote. A change of direction is not made here: it is proposed after the team has really judged it (the platform checks the colleagues' finished jobs), and a person decides.
const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 400)).filter(Boolean) : []);
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const JUDGES = ['research', 'marketing', 'sales'] as const; // each must have really reported before a change of direction is proposed

// Each quote must be in a message a person wrote in this chat; the ref is that message. Each cited record must have been read in this job.
export async function sourcesFor(a: Actor, threadId: string | null | undefined, seen: Set<string>, args: Record<string, unknown>): Promise<{ refs: string[] } | { error: string }> {
  const quotes = list(args.quotes), basis = list(args.basis).map((s) => s.replace(/^\[|\]$/g, ''));
  const mine = threadId ? (await a.dal.find<{ id: string; content: string }>('chat_messages', { thread_id: threadId, role: 'user' })) : [];
  const refs: string[] = [];
  for (const q of quotes) {
    const m = q.length >= 6 ? mine.find((x) => norm(x.content).includes(norm(q))) : undefined;
    if (!m) return { error: `The words "${q.slice(0, 60)}" were not found in anything the person wrote in this chat. Quote their exact words, at least six characters.` };
    refs.push(`chat_message:${m.id}`);
  }
  for (const b of basis) { if (!seen.has(b)) return { error: `You cited ${b} but did not read it in this job.` }; refs.push(b); }
  return refs.length ? { refs } : { error: 'Say what this rests on: quote the person (quotes) or cite a record you read (basis).' };
}

const SRC = { quotes: { type: 'array', items: { type: 'string' }, description: 'exact words the person wrote in this chat' }, basis: { type: 'array', items: { type: 'string' }, description: 'refs of records you read' } };
const UPDATE: ToolSpec = {
  name: 'update_business_plan',
  description: `Write one part of the business plan (the "My business" page), in plain words a person who has never run a business can read. Parts: ${SECTION_KEYS.map((k) => `${k} (${SECTIONS[k].label}${SECTIONS[k].direction ? ', direction' : ''})`).join('; ')}. For diagram, give the code of a diagram you made (ART-...). Every part must rest on the person's own words (quotes) or a record you read (basis). A direction part that is already set cannot be changed here: use propose_direction_change. Keep each part short and concrete; never invent facts.`,
  parameters: { type: 'object', properties: { section: { type: 'string', enum: SECTION_KEYS }, text: { type: 'string' }, why: { type: 'string', description: 'what changed and why, one line' }, ...SRC }, required: ['section', 'text'] },
};
const PROPOSE: ToolSpec = {
  name: 'propose_direction_change',
  description: 'Propose a change to the direction of the business: summary, customers, problem, offer or earns. In a chat this starts the team evaluating it; in a team job it asks the person to decide, but only after Research, Marketing and Sales have each reported on it with delegate. recommendation: go, modify or no. Never change a direction part any other way.',
  parameters: { type: 'object', properties: { section: { type: 'string', enum: SECTION_KEYS.filter((k) => SECTIONS[k].direction) }, text: { type: 'string', description: 'the new text of the part' }, recommendation: { type: 'string', enum: ['go', 'modify', 'no'] }, why: { type: 'string' }, ...SRC }, required: ['section', 'text'] },
};
const RESEARCH: ToolSpec = {
  name: 'start_research',
  description: 'Have the Research helper look into something on the public web and in the records, with sources, as a job in this chat. Use it to check an idea: demand, competitors, prices, rules. Give one clear question. Its result is posted in this chat when it ends; say that you started it, never that you already know the answer.',
  parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
};
const SURPRISE: ToolSpec = {
  name: 'start_surprise',
  description: 'Use ONLY when the person asks you to surprise them or to pick a business for them, in the business page chat. It starts the research job: Research looks at the market, you pick the most obvious gap and fill in the whole business page. It runs in the background and its summary is posted in this chat. Say plainly that you have started it, never that you already have the idea.',
  parameters: { type: 'object', properties: {}, required: [] },
};
const READ: ToolSpec = { name: 'read_business_plan', description: 'Read the current business plan (the "My business" page): each part, when it changed and what it rests on. Read it before you change or rely on it.', parameters: { type: 'object', properties: {} } };

async function runUpdate(a: Actor, thread: string | null | undefined, seen: Set<string>, args: Record<string, unknown>): Promise<string> {
  const key = str(args.section, 30);
  if (!isSection(key)) return `Error: section must be one of ${SECTION_KEYS.join(', ')}.`;
  let text = str(args.text);
  if (key === 'diagram') {
    const art = await getArtifact(a, text);
    if (!art || art.kind !== 'diagram') return 'Error: a diagram part holds the code of a diagram made earlier (ART-...). Make it first with make_diagram.';
    text = art.code ?? text;
  }
  const s = await sourcesFor(a, thread, seen, args);
  if ('error' in s) return `Not saved. ${s.error}`;
  const r = await saveSection(a, { key, text, sources: s.refs, by: 'agent:admin', why: str(args.why, 300) });
  return r.ok ? `Saved. The plan is now version ${r.v}; the page My business shows it.` : `Not saved. ${r.reason}`;
}

async function runRead(a: Actor, seen: Set<string>): Promise<string> {
  const p = await currentPlan(a);
  if (!p) return 'There is no plan yet. Nothing has been written to My business.';
  for (const k of SECTION_KEYS) if (p.sections[k]) seen.add(`plan:${k}`);
  return `Plan version ${p.v}, stage ${await stageOf(a)}.\n` + SECTION_KEYS.map((k) => { const s = p.sections[k]; return `${k} (${SECTIONS[k].label}${SECTIONS[k].direction ? ', direction' : ''}): ${s ? `${s.text} [changed ${s.at.slice(0, 10)}, rests on ${s.sources.length} source(s)]` : '(empty)'}`; }).join('\n');
}

// In a chat: nothing is proposed yet; the Admin gets a job that makes the whole team judge it first.
async function chatPropose(a: Actor, thread: string | null | undefined, seen: Set<string>, args: Record<string, unknown>): Promise<string> {
  const key = str(args.section, 30);
  if (!isSection(key) || !SECTIONS[key].direction) return 'Error: choose a direction part: summary, customers, problem, offer or earns.';
  const s = await sourcesFor(a, thread, seen, args);
  if ('error' in s) return `Not started. ${s.error}`;
  const text = str(args.text);
  if (text.length < 10) return 'Error: say what the part would become.';
  const quotes = list(args.quotes);
  const goal = `A change to the direction of the business is being considered: "${SECTIONS[key].label}" (${key}) would become: "${text.slice(0, 1200)}". The plan is not changed by one helper. Hand this to Research, Marketing and Sales with delegate, each to judge it from its own side: what the market and competitors say, how it would be marketed and what that costs, whether customers would buy and at what price. Add the Secretary if time or people are affected. Then call propose_direction_change with their findings summarised, your recommendation (go, modify or no) and this same new text. A person decides after that.`;
  const { startTask } = await import('./team.ts'); // a late import: team.ts loads this file
  await startTask(a, 'admin', goal, { threadId: thread ?? undefined, context: `Case: the person said: ${quotes.join(' / ')}`, priority: 2 });
  return 'The team will look at this from every side first, then a recommendation comes to the person to decide. Tell the person that, and that the plan has not changed.';
}

async function chatResearch(a: Actor, thread: string | null | undefined, args: Record<string, unknown>): Promise<string> {
  const q = str(args.question, 1500);
  if (q.length < 10) return 'Error: ask one clear question.';
  if (!thread) return 'Error: a research job needs a chat to report back to.';
  const live = (await a.dal.find<{ agent: string; status: string; heartbeat_at: Date | string | null; created_at: Date | string }>('agent_tasks', { thread_id: thread })).find((t) => t.agent === 'research' && (t.status === 'queued' || t.status === 'running') && Date.now() - +new Date(t.heartbeat_at ?? t.created_at) < 5 * 60_000);
  if (live) return 'Not started: Research already has a job running in this chat. Its result will be posted here. Tell the person that, and do not start another.';
  const { startTask } = await import('./team.ts'); // a late import: team.ts loads this file
  await startTask(a, 'research', q, { threadId: thread, priority: 2, context: 'Case: research for the business page' }); // "Case:" makes its steps show in the chat while it works
  return 'Started. Research will post what it found, with the sources it really read, in this chat when it ends. Tell the person it has started and that you do not know the answer yet.';
}

// In a team job: the colleagues' own finished jobs are the evidence. The platform reads them; the model cannot write them.
async function jobPropose(c: Ctx, args: Record<string, unknown>): Promise<string> {
  const a = c.a, key = str(args.section, 30);
  if (!isSection(key) || !SECTIONS[key].direction) return 'Error: choose a direction part: summary, customers, problem, offer or earns.';
  const kids = (await a.dal.find<{ agent: string; status: string; result: { summary: string } | null }>('agent_tasks', { parent_id: c.task.id })).filter((k) => k.status === 'done');
  const missing = JUDGES.filter((j) => !kids.some((k) => k.agent === j));
  if (missing.length) return `Not proposed. These colleagues have not reported on it yet: ${missing.join(', ')}. Hand each a piece with delegate, wait for their reports, then call this again.`;
  const s = await sourcesFor(a, c.task.thread_id, c.seen, args);
  if ('error' in s) return `Not proposed. ${s.error}`;
  const text = str(args.text), rec = ['go', 'modify', 'no'].includes(str(args.recommendation, 10)) ? str(args.recommendation, 10) as 'go' | 'modify' | 'no' : null;
  if (text.length < 10 || !rec) return 'Error: give the new text and a recommendation (go, modify or no).';
  const cur = (await currentPlan(a))?.sections[key]?.text ?? null, id = randomUUID();
  const views = kids.filter((k) => (JUDGES as readonly string[]).includes(k.agent) || k.agent === 'secretary').map((k) => `${k.agent[0].toUpperCase()}${k.agent.slice(1)}: ${(k.result?.summary ?? '').slice(0, 220)}`);
  await emit(a, 'admin', {
    id, kind: 'direction_proposal', v: NONE, content: { key, text, sources: s.refs, why: str(args.why, 300), recommendation: rec, views, status: 'proposed' },
    card: {
      step: DIRECTION_STEP,
      change: `Change "${SECTIONS[key].label}". Recommendation: ${rec}. ${views.join(' | ')}`.slice(0, 1400), before: { text: cur }, after: { text },
      source: { type: 'plan', ref: `agent_output:${id}`, link: '/mybusiness' },
      confidence: { score: 'pending', reason: 'Judged by the team; a person decides.' }, suggested_action: rec === 'go' ? 'approve' : rec === 'modify' ? 'edit' : 'reject',
    },
  });
  return 'Proposed. It waits for the person to decide; the plan has not changed. Say so plainly.';
}

export const updateBusinessPlanTool: Tool = { spec: UPDATE, run: (args, c) => runUpdate(c.a, c.task.thread_id, c.seen, args) };
export const proposeDirectionChangeTool: Tool = { spec: PROPOSE, run: (args, c) => jobPropose(c, args) };
export const readBusinessPlanTool: Tool = { spec: READ, run: (_args, c) => runRead(c.a, c.seen) };
// "Surprise me" said in the business page chat: the idea is found by the Admin and Research, not by the person (founder, 24 Nov 2026). Only in the idea stage, only in that chat, once at a time.
async function chatSurprise(a: Actor, thread: string | null | undefined, start?: ToolCtx['start']): Promise<string> {
  if (!thread || thread !== (await bizThreadId(a))) return 'Not started. This only works in the chat on the My business page.';
  // Busy only if it is really under way: running with a recent heartbeat, or queued for less than two minutes (an older one is stuck and may be started again).
  const recent = (d: Date | string | null) => !!d && Date.now() - +new Date(d) < 120_000, beat = (d: Date | string | null) => !!d && Date.now() - +new Date(d) < 5 * 60_000;
  const busy = (await a.dal.find<{ goal: string; status: string; created_at: Date | string; heartbeat_at: Date | string | null }>('agent_tasks', { thread_id: thread })).some((t) => t.goal.includes('chose "Surprise me"') && ((t.status === 'running' && beat(t.heartbeat_at)) || (t.status === 'queued' && recent(t.created_at))));
  if (busy) return 'Already working on it. The result will be posted here and fills in the page.';
  try { await switchToSurprise(a); } catch (e) { return `Not started. ${e instanceof Error ? e.message : 'It did not work.'}`; }
  const goal = surpriseGoal(((await getOrganisation(a))?.country as string | null | undefined) ?? null);
  if (start) await start('admin', goal, thread, 'Case: surprise me'); // at once; "Case:" makes the helpers' states show on the page while it works
  else { const { startTask } = await import('./team.ts'); await startTask(a, 'admin', goal, { threadId: thread, context: 'Case: surprise me' }); } // late import: team.ts imports this file
  return 'Started. Research and the Admin are looking at the market now. The page fills in by itself and a summary is posted in this chat. Nothing is decided: the person reacts to what comes back.';
}

export const CHAT_PLAN_TOOLS: ChatTool[] = [
  { spec: UPDATE, run: (args, c: ToolCtx) => runUpdate(c.a, c.threadId, c.seen, args) },
  { spec: PROPOSE, run: (args, c: ToolCtx) => chatPropose(c.a, c.threadId, c.seen, args) },
  { spec: READ, run: (_args, c: ToolCtx) => runRead(c.a, c.seen) },
  { spec: RESEARCH, run: (args, c: ToolCtx) => chatResearch(c.a, c.threadId, args) },
  { spec: SURPRISE, run: (_args, c: ToolCtx) => chatSurprise(c.a, c.threadId, c.start) },
];
export { JUDGES };
