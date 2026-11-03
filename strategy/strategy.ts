import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { AGENT_NAME, AGENTS, emit, gate, NONE, pausedAgents } from '../agents/core.ts';
import type { Writer } from '../agents/writer.ts';
import { workflowAccuracy } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled } from '../config/flags.ts';
import { startRun, type Executors } from '../workflows/engine.ts';

// Strategy agent and workspace (spec 6.1, 6.4). It reads one tenant's records and proposes. It cannot act:
// every recommendation is an approval card, a node edit is a draft until its card is approved, and only an
// Active node runs. This folder imports no connector and no sender; the model is passed in as a `Writer`.

export const NODE_STATUSES = ['idea', 'researched', 'proposed', 'approved', 'active', 'paused'] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];
export interface Evidence { ref: string; note: string }
export interface NodeRow {
  id: string; kind: 'department' | 'workflow'; origin: 'mapped' | 'brainstorm' | 'intake'; label: string; status: NodeStatus;
  workflow_id: string | null; evidence: Evidence[]; grounding: string[]; links: string[];
  draft: { label?: string; links?: string[]; approval_id: string } | null;
}
interface Msg { id: string; seq: number | string; role: 'user' | 'agent'; content: string; label: string | null; node_id: string | null; agent: 'builder' | 'strategy' | null }
export class FlagOffError extends AccountError {}

const say = (a: Actor, role: Msg['role'], content: string, o: { unverified?: boolean; nodeId?: string } = {}) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role, author: role === 'user' ? a.profileId : null, content, label: o.unverified ? 'unverified' : null, node_id: o.nodeId ?? null, agent: 'strategy' });

async function node(a: Actor, id: string): Promise<NodeRow> {
  const [n] = await a.dal.find<NodeRow>('strategy_nodes', { id });
  if (!n) throw new AccountError('no such node');
  return n;
}
// Moves a node one step. The old status is part of the update, so a node that moved meanwhile is not overwritten.
async function move(a: Actor, n: NodeRow, to: NodeStatus, actor: string, source?: string) {
  if (!(await a.dal.update('strategy_nodes', { status: to }, { id: n.id, status: n.status }))) throw new AccountError('this node changed; reload and try again');
  await appendAudit(a.dal, { actor, action: 'node.status', entity: `node:${n.id}`, before: { status: n.status }, after: { status: to }, source });
}
// An idea is Unverified until evidence is attached. Nodes mapped from existing records are not ideas.
const unverified = (n: NodeRow) => n.origin !== 'mapped' && n.status === 'idea' && !n.evidence.length;

// --- The saved workspace: what a person sees on returning ---------------------------------------------

export async function workspace(a: Actor) {
  const messages = (await a.dal.find<Msg>('chat_messages')).sort((x, y) => Number(x.seq) - Number(y.seq))
    .map((m) => ({ id: m.id, role: m.role, content: m.content, label: m.label, node_id: m.node_id, agent: m.agent }));
  const nodes = (await a.dal.find<NodeRow>('strategy_nodes')).sort((x, y) => x.label.localeCompare(y.label) || x.id.localeCompare(y.id))
    .map((n) => ({ ...n, label_tag: unverified(n) ? 'Unverified' : null, runs: n.status === 'active' }));
  const research = await a.dal.find('research_jobs');
  return { messages, nodes, research };
}

// One prompt, then the diagram (existing businesses): the departments and the workflows already on file.
export async function firstRun(a: Actor, prompt: string) {
  await gate(a, 'strategy');
  if ((await a.dal.find('strategy_nodes')).length) throw new AccountError('the diagram is already set up');
  if (!prompt.trim()) throw new AccountError('tell me a little about the business first');
  await say(a, 'user', prompt);
  const paused = await pausedAgents(a);
  for (const g of AGENTS) {
    await a.dal.insert('strategy_nodes', { id: randomUUID(), kind: 'department', origin: 'mapped', label: AGENT_NAME[g].replace(/ agent$/, ''), status: paused.includes(g) ? 'paused' : 'active' });
  }
  const agentNames = new Set(Object.values(AGENT_NAME));
  const workflows = (await a.dal.find<{ id: string; name: string; active_version_id: string | null }>('workflows')).filter((w) => !agentNames.has(w.name));
  for (const w of workflows) {
    await a.dal.insert('strategy_nodes', { id: randomUUID(), kind: 'workflow', origin: 'mapped', label: w.name, workflow_id: w.id, status: w.active_version_id ? 'active' : 'idea' });
  }
  await say(a, 'agent', `I have mapped ${AGENTS.length} departments and ${workflows.length} workflow(s) from what is on file. Only Active items run. Tell me what to look at next.`);
  await appendAudit(a.dal, { actor: 'agent:strategy', action: 'diagram.created', entity: `tenant:${a.dal.tenantId}`, after: { departments: AGENTS.length, workflows: workflows.length } });
}

// --- Evidence, go or no-go, activation ------------------------------------------------------------------

export async function attachEvidence(a: Actor, nodeId: string, e: Evidence) {
  await gate(a, 'strategy');
  if (!e.ref.trim() || !e.note.trim()) throw new AccountError('evidence needs a source and a note');
  const n = await node(a, nodeId);
  await a.dal.update('strategy_nodes', { evidence: [...n.evidence, e] }, { id: n.id });
  if (n.status === 'idea') await move(a, n, 'researched', 'agent:strategy', e.ref);
  await appendAudit(a.dal, { actor: a.profileId, action: 'node.evidence', entity: `node:${n.id}`, after: e, source: e.ref });
}

interface Rec { key: string; text: string; refs: string[]; source: { type: string; ref: string; link: string }; nodeId?: string; reason: string }
async function recommend(a: Actor, r: Rec) {
  const id = randomUUID();
  const out = await emit(a, 'strategy', {
    id, kind: 'recommendation', v: NONE, content: { key: r.key, text: r.text, refs: r.refs },
    card: {
      step: 'strategy_recommendation', stepType: 'request_approval', change: r.text, before: null, after: { recommendation: r.text, evidence: r.refs },
      source: r.source, confidence: { score: 'pending', reason: r.reason }, suggested_action: 'approve',
    },
  });
  await a.dal.insert('strategy_recommendations', { id, evidence: { key: r.key, refs: r.refs }, recommendation: r.text, approval_id: out.approvalId, node_id: r.nodeId ?? null });
  return { id, approvalId: out.approvalId! };
}

// Go or no-go: a researched node with evidence goes to a person as a card. Nothing is built from it.
export async function proposeNode(a: Actor, nodeId: string, rationale: string) {
  await gate(a, 'strategy');
  const n = await node(a, nodeId);
  if (n.status !== 'researched' || !n.evidence.length) throw new AccountError('only a researched node with evidence can be put forward');
  const r = await recommend(a, {
    key: `go:${n.id}`, text: `Go or no-go: "${n.label}". ${rationale}`, refs: n.evidence.map((e) => e.ref),
    source: { type: 'node', ref: `node:${n.id}`, link: `/business/${n.id}` }, nodeId: n.id,
    reason: `${n.evidence.length} piece(s) of evidence attached`,
  });
  await move(a, n, 'proposed', 'agent:strategy', `approval:${r.approvalId}`);
  await say(a, 'agent', `I put "${n.label}" forward for a go or no-go. It needs a person's decision.`, { nodeId: n.id });
  return r;
}

// Reflects a decided card onto its node. Approved: Proposed becomes Approved. Rejected: back to Researched.
export async function settleRecommendation(a: Actor, recId: string) {
  const [rec] = await a.dal.find<{ id: string; approval_id: string; node_id: string | null; status: string }>('strategy_recommendations', { id: recId });
  if (!rec || rec.status !== 'proposed') throw new AccountError('no open recommendation with that id');
  const [ap] = await a.dal.find<{ status: string }>('approvals', { id: rec.approval_id });
  if (ap?.status !== 'approved' && ap?.status !== 'rejected') throw new AccountError('this recommendation has not been decided yet');
  await a.dal.update('strategy_recommendations', { status: ap.status }, { id: rec.id });
  const n = rec.node_id ? await node(a, rec.node_id) : null;
  if (n?.status === 'proposed') await move(a, n, ap.status === 'approved' ? 'approved' : 'researched', a.profileId, `approval:${rec.approval_id}`);
  return ap.status;
}

// Approved -> Active is an admin's decision. A workflow node also needs its workflow turned on through the builder path.
export async function activateNode(a: Actor, nodeId: string) {
  await requireAdmin(a);
  const n = await node(a, nodeId);
  if (n.status !== 'approved') throw new AccountError(`"${n.label}" must be approved before it can be turned on`);
  if (n.workflow_id) {
    const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: n.workflow_id });
    if (!wf?.active_version_id) throw new AccountError('its workflow has not been turned on yet; that follows the normal builder path');
  }
  await move(a, n, 'active', a.profileId);
}

export async function setNodePaused(a: Actor, nodeId: string, paused: boolean) {
  await requireAdmin(a);
  const n = await node(a, nodeId);
  if (n.status !== (paused ? 'active' : 'paused')) throw new AccountError(paused ? 'only an active node can be paused' : 'only a paused node can be resumed');
  await move(a, n, paused ? 'paused' : 'active', a.profileId);
}

// Only an Active node runs, and only through the workflow engine (which checks the workflow's own live version).
export async function runNode(a: Actor, nodeId: string, trigger: { type: string }, ex: Executors = {}) {
  const n = await node(a, nodeId);
  if (n.status !== 'active') throw new AccountError(`"${n.label}" is ${n.status}, so it does not run`);
  if (!n.workflow_id) throw new AccountError(`"${n.label}" is a department; it has no workflow to run`);
  return startRun(a.dal, n.workflow_id, trigger, ex);
}

// Editing a node writes a draft and raises a card. The node and its workflow stay as they are until the card is approved.
export async function editNode(a: Actor, nodeId: string, change: { label?: string; links?: string[] }) {
  await gate(a, 'strategy');
  const n = await node(a, nodeId);
  if (n.draft) throw new AccountError('this node already has a change waiting for a decision');
  if (change.label === undefined && change.links === undefined) throw new AccountError('nothing to change');
  if (change.label !== undefined && !change.label.trim()) throw new AccountError('a node needs a name');
  const known = new Set((await a.dal.find<NodeRow>('strategy_nodes')).map((x) => x.id));
  if (change.links?.some((l) => l === n.id || !known.has(l))) throw new AccountError('a link must point to another node on this diagram');
  const out = await emit(a, 'strategy', {
    kind: 'node_edit', v: NONE, content: { node_id: n.id, change },
    card: {
      step: 'node_edit', stepType: 'request_approval', change: `Change "${n.label}" on the business diagram?`,
      before: { label: n.label, links: n.links }, after: { label: change.label ?? n.label, links: change.links ?? n.links },
      source: { type: 'node', ref: `node:${n.id}`, link: `/business/${n.id}` }, confidence: { score: 'pending', reason: 'A change made by a person; nothing live is touched' }, suggested_action: 'approve',
    },
  });
  await a.dal.update('strategy_nodes', { draft: { ...change, approval_id: out.approvalId! } }, { id: n.id });
  return out.approvalId!;
}

export async function applyNodeEdit(a: Actor, nodeId: string) {
  const n = await node(a, nodeId);
  if (!n.draft) throw new AccountError('no change is waiting on this node');
  const [ap] = await a.dal.find<{ status: string }>('approvals', { id: n.draft.approval_id });
  if (ap?.status !== 'approved' && ap?.status !== 'rejected') throw new AccountError('this change has not been decided yet');
  const { approval_id, ...change } = n.draft;
  await a.dal.update('strategy_nodes', ap.status === 'approved' ? { ...change, draft: null } : { draft: null }, { id: n.id });
  await appendAudit(a.dal, { actor: a.profileId, action: `node.edit_${ap.status}`, entity: `node:${n.id}`, before: { label: n.label, links: n.links }, after: change, source: `approval:${approval_id}` });
}

// --- Reading the business ---------------------------------------------------------------------------------

interface Change { id: string; price_id: string; previous_value: string | number; new_value: string | number }
interface QuoteRow { id: string; margin: string | number | null; status: string; items: { price_id?: string }[] }

// The share a price must move before the strategy agent raises it (0.08 = 8%) is the organisation's own setting,
// set by an admin (founder, 3 Nov 2026). No default: unset means nothing is raised, and `analyse` says so.
export async function setPriceMoveThreshold(a: Actor, share: number | null) {
  if (share !== null && !(Number.isFinite(share) && share > 0)) throw new AccountError('the price move is a share above 0');
  await requireAdmin(a);
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, price_move_threshold: share } });
}

// Reads this tenant's price changes, quotes and workflow approvals. A price move becomes a recommendation only at
// or above the organisation's price move setting. Quotes below the margin threshold are grouped into one
// recommendation. A key stops repeats.
export async function analyse(a: Actor) {
  await gate(a, 'strategy');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as { price_move_threshold?: number | null };
  const priceMove = settings.price_move_threshold ?? null;
  if (priceMove === null) throw new AccountError('an admin must say how large a price move is worth raising (Settings) before prices can be analysed');
  const seen = new Set((await a.dal.find<{ evidence: { key: string } }>('strategy_recommendations')).map((r) => r.evidence.key));
  const quotes = await a.dal.find<QuoteRow>('quotes');
  const made: { id: string; approvalId: string; text: string }[] = [];
  const pct = (x: number) => `${(Math.abs(x) * 100).toFixed(1)}%`;

  const moves = [];
  for (const c of await a.dal.find<Change>('price_changes')) {
    const from = Number(c.previous_value), to = Number(c.new_value);
    if (!(from > 0)) continue;
    const [p] = await a.dal.find<{ item: string; currency: string }>('prices', { id: c.price_id });
    const used = quotes.filter((q) => q.items.some((i) => i.price_id === c.price_id)).length;
    const move = { changeId: c.id, item: p?.item ?? 'an item', share: (to - from) / from, from, to, currency: p?.currency ?? '', quotesUsing: used };
    moves.push(move);
    if (Math.abs(move.share) < priceMove || seen.has(`price_change:${c.id}`)) continue;
    const text = `The price of ${move.item} moved ${move.share > 0 ? 'up' : 'down'} ${pct(move.share)} (from ${from} to ${to} ${move.currency}). ${used} quote(s) use this price; check them.`;
    made.push({ ...(await recommend(a, { key: `price_change:${c.id}`, text, refs: [`price_change:${c.id}`], source: { type: 'price_change', ref: `price_change:${c.id}`, link: `/prices/${c.price_id}` }, reason: 'Worked out from two recorded prices' })), text });
  }

  const t = ((await getOrganisation(a))?.settings as { margin_threshold?: number | null } | undefined)?.margin_threshold ?? null;
  const live = quotes.filter((q) => ['draft', 'pending_approval', 'approved'].includes(q.status));
  const below = t === null ? [] : live.filter((q) => q.margin !== null && Number(q.margin) < t).map((q) => q.id).sort();
  const belowKey = `below_margin:${below.join(',')}`;
  if (below.length && !seen.has(belowKey)) {
    const text = `${below.length} open quote(s) are below the margin threshold of ${(t! * 100).toFixed(1)}% over cost. Review them or the prices they rest on.`;
    made.push({ ...(await recommend(a, { key: belowKey, text, refs: below.map((id) => `quote:${id}`), source: { type: 'quote', ref: `quote:${below[0]}`, link: `/quotes/${below[0]}` }, reason: 'Compared with the threshold the organisation set' })), text });
  }

  const margins = quotes.filter((q) => q.margin !== null).map((q) => Number(q.margin));
  const byStatus: Record<string, number> = {};
  for (const q of quotes) byStatus[q.status] = (byStatus[q.status] ?? 0) + 1;
  const workflows = [];
  for (const w of await a.dal.find<{ id: string; name: string }>('workflows')) workflows.push({ name: w.name, ...(await workflowAccuracy(a.dal, w.id)) });
  return {
    recommendations: made,
    report: { priceMoves: moves, quotes: { byStatus, averageMargin: margins.length ? margins.reduce((s, m) => s + m, 0) / margins.length : null }, workflows },
  };
}

// --- Brainstorm, chat, background research (text only) ------------------------------------------------------

const RULES = 'You are a brainstorm partner for a business. You cannot act, send or change anything. Every idea you give is unverified until evidence is attached; say so. Use plain English.';

// Ideas come from the writer, grounded in this tenant's own records where it can cite one. A grounding reference is
// a hint, not evidence, so every idea stays Unverified until someone attaches evidence. Ideas are nodes in Idea status.
export async function brainstorm(a: Actor, topic: string, w: Writer) {
  await gate(a, 'strategy');
  const facts: Record<string, string> = {};
  for (const c of (await a.dal.find<Change>('price_changes')).slice(0, 20)) facts[`price_change:${c.id}`] = `a price went from ${c.previous_value} to ${c.new_value}`;
  for (const q of (await a.dal.find<QuoteRow>('quotes')).slice(0, 20)) facts[`quote:${q.id}`] = `a quote (${q.status}) with margin ${q.margin ?? 'unknown'}`;
  const input = `Topic: ${topic}\nRecords you may cite:\n${Object.entries(facts).map(([k, v]) => `${k}: ${v}`).join('\n') || '(none)'}\n` +
    'Give up to 5 ideas, one per line, as: idea | record id. Use only the record ids above, or "none".';
  const ideas = (await w.write(RULES, input)).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5).map((l) => {
    const i = l.lastIndexOf('|');
    const ref = i < 0 ? '' : l.slice(i + 1).trim();
    return { text: (i < 0 ? l : l.slice(0, i)).trim(), grounding: ref in facts ? [ref] : [] };
  }).filter((x) => x.text);
  const made = [];
  for (const i of ideas) {
    const id = randomUUID();
    await a.dal.insert('strategy_nodes', { id, kind: 'workflow', origin: 'brainstorm', label: i.text, grounding: i.grounding });
    await say(a, 'agent', `Unverified idea: ${i.text}${i.grounding.length ? ` (based on ${i.grounding[0]})` : ''}`, { unverified: true, nodeId: id });
    made.push({ nodeId: id, ...i });
  }
  await emit(a, 'strategy', { kind: 'brainstorm', v: { model: w.model, prompt: w.promptVersion }, content: { topic, ideas: made } });
  return made;
}

// `recorded`: the person's message is already saved (they were asked which agent, then chose this one).
export async function chat(a: Actor, text: string, w: Writer, recorded = false) {
  await gate(a, 'strategy');
  if (!text.trim()) throw new AccountError('write a message first');
  if (!recorded) await say(a, 'user', text);
  const { nodes } = await workspace(a);
  const reply = await w.write(RULES, `Diagram: ${nodes.map((n) => `${n.label} (${n.status})`).join('; ') || '(empty)'}\nMessage: ${text}`);
  await say(a, 'agent', reply || 'I have nothing to add yet.');
  return reply;
}

export interface Researcher { (topic: string): Promise<{ summary: string; evidence: Evidence[] }> }

export async function startResearch(a: Actor, topic: string, nodeId?: string) {
  await gate(a, 'strategy');
  if (!topic.trim()) throw new AccountError('say what to look into');
  if (nodeId) await node(a, nodeId);
  const id = randomUUID();
  await a.dal.insert('research_jobs', { id, topic, node_id: nodeId ?? null, created_by: a.profileId });
  await say(a, 'agent', `I have started looking into "${topic}". I will post here when I am done.`, { nodeId });
  return id;
}

// Run by a worker with no one watching. In-app only: the summary lands in the chat (the channel is an open decision).
// Evidence needs a source. A failed job says so in the chat instead of going quiet.
export async function runResearch(a: Actor, jobId: string, research: Researcher) {
  await gate(a, 'strategy');
  const [job] = await a.dal.find<{ id: string; topic: string; node_id: string | null; status: string }>('research_jobs', { id: jobId });
  if (!job || job.status !== 'queued') throw new AccountError('no queued research with that id');
  await a.dal.update('research_jobs', { status: 'running' }, { id: job.id });
  try {
    const r = await research(job.topic);
    if (!r.summary.trim() || r.evidence.some((e) => !e.ref.trim() || !e.note.trim())) throw new AccountError('the research came back without a summary or without a source');
    await a.dal.update('research_jobs', { status: 'done', summary: r.summary }, { id: job.id });
    for (const e of r.evidence) if (job.node_id) await attachEvidence(a, job.node_id, e);
    await say(a, 'agent', `Research on "${job.topic}" is done. ${r.summary}${job.node_id ? ' I attached the evidence to the node.' : ''}`, { nodeId: job.node_id ?? undefined });
    await emit(a, 'strategy', { kind: 'research_summary', v: NONE, content: { job_id: job.id, topic: job.topic, summary: r.summary, evidence: r.evidence } });
  } catch (e) {
    await a.dal.update('research_jobs', { status: 'failed', summary: (e as Error).message }, { id: job.id });
    await say(a, 'agent', `Research on "${job.topic}" did not finish: ${(e as Error).message}`, { nodeId: job.node_id ?? undefined });
  }
}

// --- Idea to business (Stage D): unreachable unless its flag is on --------------------------------------------

// Records the idea as a node and queues desk research. Nothing is built; a person still decides every go.
export async function startIdeaIntake(a: Actor, idea: string) {
  if (!(await isEnabled(a.dal, 'idea_to_business_intake'))) throw new FlagOffError('Idea-to-business intake is switched off.');
  await gate(a, 'strategy');
  if (!idea.trim()) throw new AccountError('tell me about your idea');
  const id = randomUUID();
  await a.dal.insert('strategy_nodes', { id, kind: 'workflow', origin: 'intake', label: idea.trim().slice(0, 120) });
  await say(a, 'user', idea, { nodeId: id });
  return { nodeId: id, researchId: await startResearch(a, idea, id) };
}
