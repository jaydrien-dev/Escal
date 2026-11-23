import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { approve, reject, type ApprovalRow } from '../approvals/approvals.ts';
import { brief } from '../agents/brief.ts';
import { AGENT_NAME, AGENTS, type Agent } from '../agents/capabilities.ts';
import { memoryBlock, remember } from '../agents/own-memory.ts';
import { ROSTER, TERSE, type TeamDeps } from '../agents/team.ts';
import { appendAudit } from '../audit/audit.ts';
import { fence } from '../config/untrusted.ts';
import { raiseBriefing, BRIEFING, GRANTABLE } from './briefing.ts';

// The briefing room (founder, 21 Nov 2026): the owner calls a briefing for a goal; the six helpers each read it and either have a question (they pulse) or are clear (they glow green).
// The owner taps a pulsing helper to let it ask, answers by voice or text, and the helper decides again. When all six are clear the owner ends the briefing: what was answered becomes the
// brief (chat/briefing.ts), with the permissions the owner ticked at the end. A helper asks only what the brief, memory, records and earlier answers do not already tell it.
interface Item { id: string; thread_id: string; agent: string; question: string; answer: string | null; status: 'working' | 'asking' | 'answered' | 'clear' | 'failed'; closed: boolean; created_at: Date | string }
export type RoomState = 'working' | 'asking' | 'clear' | 'failed';
export interface Room { open: boolean; goal: string; agents: { agent: Agent; name: string; state: RoomState; question: string }[]; ready: boolean; grant: { allow: string[]; limit: number; days: number } | null }

const open = async (a: Actor, threadId: string) => (await a.dal.find<Item>('briefing_items', { thread_id: threadId })).filter((x) => !x.closed).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
const text = (v: unknown, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Has this chat ever had a briefing room? Such a chat is steered by briefings: it has no message box. */
export const hasRoom = async (a: Actor, threadId: string) => (await a.dal.find<Item>('briefing_items', { thread_id: threadId })).length > 0;

/** What the owner let the team do by itself the last time they ended a briefing (founder, 23 Nov 2026: do not ask for every permission again each time). Null the very first time. */
async function lastGrant(a: Actor): Promise<Room['grant']> {
  const [r] = (await a.dal.find<ApprovalRow & { decided_at?: Date | string | null; payload: { scope?: string } | null }>('approvals', { step: BRIEFING, status: 'approved' })).filter((x) => x.payload?.scope === 'goal').sort((x, y) => +new Date(y.decided_at ?? 0) - +new Date(x.decided_at ?? 0));
  if (!r) return null;
  const after = (r.edited_after ?? r.proposal.after ?? {}) as Record<string, unknown>;
  return { allow: String(after.allow ?? '').split(/[,\s]+/).filter((k) => (GRANTABLE as readonly string[]).includes(k)), limit: Number(after.limit_per_item) || 0, days: Number(after.days) || 7 };
}

/** Where the briefing room stands: the goal and, for each helper, working, asking (with its question), clear or failed. */
export async function roomOf(a: Actor, threadId: string): Promise<Room> {
  const rows = await open(a, threadId);
  const goal = rows.find((x) => x.agent === 'goal')?.question ?? '';
  const agents = AGENTS.map((g) => {
    const last = rows.filter((x) => x.agent === g).at(-1);
    const state: RoomState = !last ? 'working' : last.status === 'asking' ? 'asking' : last.status === 'clear' ? 'clear' : last.status === 'failed' ? 'failed' : 'working';
    return { agent: g, name: AGENT_NAME[g], state, question: state === 'asking' ? last!.question : '' };
  });
  const ready = rows.length > 0 && agents.every((x) => x.state === 'clear' || x.state === 'failed');
  return { open: rows.length > 0, goal, agents, ready, grant: ready ? await lastGrant(a) : null };
}

/** One helper decides whether it needs anything from the owner. It never asks for what it can find. Failing to reach the model never counts as clear. */
async function round(a: Actor, deps: TeamDeps, threadId: string, agent: Agent): Promise<void> {
  const rows = await open(a, threadId);
  const mine = rows.filter((x) => x.agent === agent).at(-1);
  if (!mine || mine.status !== 'working') return;
  const goal = rows.find((x) => x.agent === 'goal')?.question ?? '';
  const said = rows.filter((x) => x.answer).map((x) => (x.question ? `${AGENT_NAME[x.agent as Agent] ?? x.agent} asked: ${x.question}\nThe owner answered: ${fence(x.answer!)}` : `The owner briefed the ${AGENT_NAME[x.agent as Agent] ?? x.agent} alone: ${fence(x.answer!)}`)).join('\n');
  try {
    const system = `You are the ${AGENT_NAME[agent]}, one of six colleagues who run this business together (${ROSTER}). ${TERSE}\n${await brief(a, threadId)}${await memoryBlock(a.dal, agent)}`;
    const ask = `The owner is briefing the team on a goal that will run for hours, days or weeks: "${fence(goal)}".${said ? `\nAlready asked and answered in this briefing:\n${said}` : ''}\nDecide whether YOU need anything from the owner to do your own part of this goal on your own from now on: a fact, a permission, a limit, a preference. Do not ask for what the briefing, memory, the records or the answers above already tell you, or what you can find yourself, and do not ask for the sake of it. If you need something, ask ONE short specific question and put your suggested answer in it. Reply JSON only: {"ask":"the question, or empty if you are clear"}`;
    // The model may spend most of its allowance thinking: if it runs out of room, one more try with plenty.
    const r = await deps.brain({ system, messages: [{ role: 'user', content: ask }], tools: [], maxTokens: 1500 }).catch(() => deps.brain({ system, messages: [{ role: 'user', content: ask }], tools: [], maxTokens: 6000 }));
    const m = r.content.match(/\{[\s\S]*\}/);
    const out = m ? JSON.parse(m[0]) as { ask?: unknown } : null;
    if (!out) throw new Error('no answer');
    const q = text(out.ask, 400);
    await a.dal.update('briefing_items', q ? { question: q, status: 'asking' } : { status: 'clear' }, { id: mine.id });
  } catch { await a.dal.update('briefing_items', { status: 'failed' }, { id: mine.id }).catch(() => undefined); }
}

/** The owner calls a briefing: the room opens and all six helpers start reading at once. Already open: nothing changes. */
export async function openRoom(a: Actor, deps: TeamDeps, threadId: string, goal: string, o: { asks?: { agent: Agent; question: string }[]; quiet?: boolean } = {}): Promise<Room> {
  if ((await open(a, threadId)).length) return roomOf(a, threadId);
  const add = (agent: string, question: string, status: Item['status']) => a.dal.insert('briefing_items', { id: randomUUID(), thread_id: threadId, agent, question, status });
  await add('goal', goal.trim().slice(0, 300) || 'Keep this client moving to paid, as fast as is safe.', 'clear');
  const reading: Agent[] = [];
  // A room the team opens itself (a question it already has) starts with those questions asking; `quiet` leaves everyone else clear, otherwise the rest read the goal as usual.
  for (const g of AGENTS) { const ask = o.asks?.find((x) => x.agent === g); if (ask) await add(g, ask.question.slice(0, 1200), 'asking'); else if (o.quiet) await add(g, '', 'clear'); else { await add(g, '', 'working'); reading.push(g); } }
  await appendAudit(a.dal, { actor: a.profileId, action: 'briefing.room_opened', entity: `chat_thread:${threadId}`, after: { by: o.asks ? 'team' : 'person' } });
  for (const g of reading) void round(a, deps, threadId, g);
  return roomOf(a, threadId);
}

/** Chats whose room has a helper waiting to ask: the Workspace tab pulses and the Inbox bell lists them. */
export async function roomsAsking(a: Actor): Promise<{ id: string; at: number }[]> {
  const rows = (await a.dal.find<Item>('briefing_items')).filter((x) => !x.closed).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
  const last = new Map<string, Item>();
  for (const x of rows) if (x.agent !== 'goal') last.set(`${x.thread_id}|${x.agent}`, x);
  const at = new Map<string, number>();
  for (const x of last.values()) if (x.status === 'asking') at.set(x.thread_id, Math.max(at.get(x.thread_id) ?? 0, +new Date(x.created_at)));
  return [...at].map(([id, when]) => ({ id, at: when }));
}

/** The owner's answer to the helper that is asking. It reads it and either asks the next thing or goes clear. */
export async function answerRoom(a: Actor, deps: TeamDeps, threadId: string, agent: string, answer: string): Promise<Room> {
  const last = (await open(a, threadId)).filter((x) => x.agent === agent).at(-1);
  const said = answer.trim().slice(0, 1000);
  if (last?.status === 'asking' && said) {
    await a.dal.update('briefing_items', { answer: said, status: 'answered' }, { id: last.id });
    await a.dal.insert('briefing_items', { id: randomUUID(), thread_id: threadId, agent, question: '', status: 'working' });
    void round(a, deps, threadId, agent as Agent);
  } else if (last && last.status !== 'working' && said && AGENTS.includes(agent as Agent)) {
    // The owner briefs one helper on its own (founder, 23 Nov 2026: tap a helper to brief it individually): it reads it, keeps it in its own memory, and may ask a follow-up or stay clear.
    await a.dal.insert('briefing_items', { id: randomUUID(), thread_id: threadId, agent, question: '', answer: said, status: 'answered' });
    await a.dal.insert('briefing_items', { id: randomUUID(), thread_id: threadId, agent, question: '', status: 'working' });
    await remember(a.dal, agent as Agent, 'note', `The owner briefed me: ${said}`, 'briefing');
    await appendAudit(a.dal, { actor: a.profileId, action: 'briefing.room_told', entity: `chat_thread:${threadId}`, after: { agent } });
    void round(a, deps, threadId, agent as Agent);
  }
  return roomOf(a, threadId);
}

/** Stop closes the room without making a brief. */
export async function closeRoom(a: Actor, threadId: string): Promise<void> { for (const x of await open(a, threadId)) await a.dal.update('briefing_items', { closed: true }, { id: x.id }); }

/** End the briefing: only when nobody is still asking or reading. What was answered becomes the brief; the owner's ticked kinds and limit are the permissions. */
export async function endRoom(a: Actor, threadId: string, o: { allow: string[]; limit: number; days: number }): Promise<boolean> {
  const room = await roomOf(a, threadId);
  if (!room.open || !room.ready) return false;
  const rows = await open(a, threadId);
  for (const x of (await a.dal.find<ApprovalRow & { payload: { thread?: string } | null }>('approvals', { step: BRIEFING })).filter((y) => (y.status === 'pending' || y.status === 'escalated') && y.payload?.thread === threadId)) await reject(a, x.id, 'Replaced by a briefing in the room.').catch(() => undefined);
  const questions = rows.filter((x) => x.answer).map((x, i) => ({ key: `${x.agent}_${i + 1}`, ask: x.question ? `${AGENT_NAME[x.agent as Agent] ?? x.agent} asked: ${x.question}` : `The owner briefed the ${AGENT_NAME[x.agent as Agent] ?? x.agent} alone:`, default: x.answer! }));
  const id = await raiseBriefing(a.dal, threadId, { scope: 'goal', agent: 'admin', goal: room.goal, days: Math.min(365, Math.max(1, Math.round(o.days) || 7)), allow: o.allow, limit: Math.max(0, Number(o.limit) || 0), questions });
  if (!id) return false;
  await approve(a, id); // the owner ending the briefing is the approval
  for (const x of rows) await a.dal.update('briefing_items', { closed: true }, { id: x.id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'briefing.room_ended', entity: `approval:${id}`, after: { asked: questions.length } });
  return true;
}
