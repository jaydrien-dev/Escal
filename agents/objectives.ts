import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { LOST } from '../chat/clients.ts';
import { MOVE_WINDOW_DAYS } from '../config/asks.ts';
import { addLesson, lessonProblem } from '../seed/seed.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Objectives and moves (Session 23). An objective is a target with a day, set by an admin in plain words. Every job the operator starts names the objective it serves; that is a
// "move". What came of a move is only a person's words (or, later, a recorded event), never the model's claim. A move with no word after its window is "unknown", never "worked".
const DAY = 86_400_000;
export interface ObjectiveRow { id: string; title: string; due_on: Date | string; status: 'active' | 'met' | 'dropped'; created_at: Date | string }
export interface MoveRow { id: string; objective_id: string; task_id: string | null; client_id: string | null; what: string; why: string | null; window_days: number; result: 'worked' | 'failed' | null; said: string | null; created_at: Date | string }
export type MoveState = 'worked' | 'failed' | 'waiting' | 'unknown';

export async function addObjective(a: Actor, title: string, dueOn: string, now = new Date()): Promise<string> {
  await requireAdmin(a);
  const t = title.trim(), d = new Date(`${dueOn}T00:00:00Z`);
  if (t.length < 5 || t.length > 200) throw new AccountError('Say the target in a short sentence, with the number you are aiming at.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || Number.isNaN(+d)) throw new AccountError('Pick the day it should be reached by.');
  if (+d < now.getTime() - DAY) throw new AccountError('That day has already passed.');
  const id = randomUUID();
  await a.dal.insert('objectives', { id, title: t, due_on: dueOn, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'objective.added', entity: `objective:${id}`, after: { title: t, due_on: dueOn } });
  return id;
}

export async function closeObjective(a: Actor, id: string, status: 'met' | 'dropped'): Promise<void> {
  await requireAdmin(a);
  if (!(await a.dal.update('objectives', { status }, { id, status: 'active' }))) throw new AccountError('That objective is not open.');
  await appendAudit(a.dal, { actor: a.profileId, action: `objective.${status}`, entity: `objective:${id}` });
}

/** Open objectives, oldest first: the order the operator numbers them in. */
export const activeObjectives = async (dal: TenantDal) =>
  (await dal.find<ObjectiveRow>('objectives', { status: 'active' })).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));

export async function recordMove(dal: TenantDal, m: { objective_id: string | null; task_id: string; client_id?: string; what: string; why?: string }): Promise<void> {
  const id = randomUUID();
  await dal.insert('moves', { id, ...m, client_id: m.client_id ?? null, what: m.what.slice(0, 600), why: m.why?.slice(0, 300) ?? null, window_days: MOVE_WINDOW_DAYS });
  await appendAudit(dal, { actor: m.objective_id ? 'system:operator' : 'system:swarm', action: 'move.started', entity: `move:${id}`, after: { objective: m.objective_id, task: m.task_id } });
}

export function moveState(m: Pick<MoveRow, 'result' | 'window_days' | 'created_at'>, now: Date): MoveState {
  return m.result ?? (now.getTime() - +new Date(m.created_at) > m.window_days * DAY ? 'unknown' : 'waiting');
}

/** A person's word on what came of a move. Said once; optionally also kept as a lesson (checked for names and figures first, so a bad one saves nothing). */
export async function recordResult(a: Actor, moveId: string, result: 'worked' | 'failed', said: string, lesson?: string): Promise<void> {
  await requireAdmin(a);
  if (!['worked', 'failed'].includes(result)) throw new AccountError('Say whether it worked or not.');
  if (said.trim().length < 3 || said.length > 500) throw new AccountError('Write what happened, in a few words.');
  if (lesson?.trim()) {
    const names = (await a.dal.find<{ name: string }>('counterparties')).map((p) => p.name);
    const bad = lessonProblem(lesson, names);
    if (bad) throw new AccountError(bad);
  }
  if (!(await a.dal.update('moves', { result, said: said.trim(), said_by: a.profileId, decided_at: new Date() }, { id: moveId, result: null }))) throw new AccountError('That move already has a result, or does not exist.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'move.result', entity: `move:${moveId}`, after: { result } });
  if (lesson?.trim()) await addLesson(a, { tried: lesson, result, advice: result === 'worked' ? 'repeat' : 'avoid' });
}

/**
 * Reading the client's chat back (Session 30): for a move about one client that has no result yet, did the client write to us AFTER the move started, inside its window? Said once per move, as an audit note
 * ("the client replied afterwards"). A reply is not success, so it never sets a result: it only goes into what the operator and the person read.
 */
export async function sweepMoveReplies(dal: TenantDal, now: Date): Promise<number> {
  const open = (await dal.find<MoveRow>('moves')).filter((m) => m.result === null && m.client_id);
  if (!open.length) return 0;
  const done = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'move.client_replied' })).map((e) => e.entity));
  const msgs = await dal.find<{ role: string; author: string | null; thread_id: string | null; created_at: Date | string }>('chat_messages');
  const threads = await dal.find<{ id: string; client_id: string | null }>('chat_threads');
  let n = 0;
  for (const m of open) {
    if (done.has(`move:${m.id}`)) continue;
    const from = +new Date(m.created_at), to = Math.min(from + m.window_days * DAY, now.getTime());
    const mine = new Set(threads.filter((t) => t.client_id === m.client_id).map((t) => t.id));
    // a message from the client is mail that joined the chat: a user message with no author (a teammate's message has one)
    if (!msgs.some((x) => x.role === 'user' && !x.author && x.thread_id && mine.has(x.thread_id) && +new Date(x.created_at) > from && +new Date(x.created_at) <= to)) continue;
    await appendAudit(dal, { actor: 'system:events', action: 'move.client_replied', entity: `move:${m.id}`, after: { client: m.client_id } });
    n++;
  }
  return n;
}

/** For the operator: the objectives (numbered) and what came of recent moves, in plain lines. Empty when no objective is set. */
export async function objectivesBrief(dal: TenantDal, now: Date): Promise<string> {
  const objs = await activeObjectives(dal);
  if (!objs.length) return '';
  const moves = (await dal.find<MoveRow>('moves')).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, 20);
  const replied = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'move.client_replied' })).map((e) => e.entity));
  return [
    `Objectives (every job must serve one, by number): ${objs.map((o, i) => `${i + 1}. ${o.title} (by ${String(o.due_on).slice(0, 10)})`).join(' | ')}`,
    `What came of earlier moves (a person's words; "unknown" means nobody has said, not that it worked): ${moves.map((m) => {
      const s = moveState(m, now), n = objs.findIndex((o) => o.id === m.objective_id) + 1;
      return `[objective ${n || '-'}, ${s}${m.said ? `: ${m.said.slice(0, 100)}` : ''}${replied.has(`move:${m.id}`) ? '; the client wrote back afterwards, which is not yet a result' : ''}] ${m.what.slice(0, 100)}`;
    }).join(' | ') || 'none yet'}`,
  ].join('\n');
}

/** For the Settings page: each open objective with its moves, newest first. */
export async function objectivesView(dal: TenantDal, now = new Date()) {
  const moves = await dal.find<MoveRow>('moves');
  return (await activeObjectives(dal)).map((o) => ({
    ...o, due_on: String(o.due_on).slice(0, 10),
    moves: moves.filter((m) => m.objective_id === o.id).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).map((m) => ({ id: m.id, what: m.what, why: m.why, said: m.said, state: moveState(m, now) })),
  }));
}

/**
 * A result from a recorded event, not from words: for a move about one client, a quote for that client approved, or a payment marked received, AFTER the move started and inside its window.
 * It says "followed by", never "caused by", and only ever marks a move as worked (an event cannot show that a move failed: that stays unknown until a person says so).
 */
export async function sweepMoveEvents(dal: TenantDal, now: Date): Promise<number> {
  const open = (await dal.find<MoveRow>('moves')).filter((m) => m.result === null && m.client_id);
  if (!open.length) return 0;
  const audit = await dal.find<{ action: string; entity: string; at: Date | string; after: { status?: string; stage?: string } | null }>('audit_log');
  const quoteClient = new Map((await dal.find<{ id: string; client_id: string }>('quotes')).map((q) => [q.id, q.client_id]));
  let n = 0;
  for (const m of open) {
    const from = +new Date(m.created_at), to = from + m.window_days * DAY;
    const hit = audit.find((e) => {
      const t = +new Date(e.at);
      if (t <= from || t > to) return false;
      if (e.action === 'quote.approved') return quoteClient.get(e.entity.slice(e.entity.indexOf(':') + 1)) === m.client_id;
      return e.action === 'payment.marked' && e.after?.status === 'received' && e.entity === `counterparty:${m.client_id}`;
    });
    // Going backward is a recorded result too (founder, 20 Nov 2026): the client was marked Lost after the move. Still "followed by", never "caused by".
    const setback = hit ? undefined : audit.find((e) => { const t = +new Date(e.at); return t > from && t <= to && e.action === 'client.stage_changed' && e.entity === `counterparty:${m.client_id}` && e.after?.stage === LOST; });
    if (!hit && !setback) continue;
    const result = hit ? 'worked' : 'failed', event = (hit ?? setback)!.action;
    const said = setback ? 'Followed by a recorded setback: this client was marked Lost.' : hit!.action === 'quote.approved' ? 'Followed by a recorded event: a quote for this client was approved.' : 'Followed by a recorded event: a payment from this client was marked received.';
    if (await dal.update('moves', { result, said, said_by: 'system:events', decided_at: now }, { id: m.id, result: null })) {
      await appendAudit(dal, { actor: 'system:events', action: 'move.result', entity: `move:${m.id}`, after: { result, event } });
      n++;
    }
  }
  return n;
}

/** A helper's lesson from a move that has a result. It says what KIND of thing was tried (no names, figures or links: the same check as every lesson). Once per move. */
export async function saveHelperLesson(a: Actor, agent: string, moveId: string, tried: string): Promise<string> {
  const [m] = await a.dal.find<MoveRow>('moves', { id: moveId });
  if (!m) return 'No move has that id.';
  if (!m.result) return 'That move has no result yet, so there is nothing to learn from it.';
  if ((await a.dal.find<{ entity: string }>('audit_log', { action: 'lesson.from_helper' })).some((e) => e.entity === `move:${moveId}`)) return 'A lesson was already written from that move.';
  const bad = lessonProblem(tried, (await a.dal.find<{ name: string }>('counterparties')).map((p) => p.name));
  if (bad) return `Not saved. ${bad}`;
  const id = randomUUID();
  await a.dal.insert('lessons', { id, tried: tried.trim(), result: m.result, advice: m.result === 'worked' ? 'repeat' : 'avoid', origin: 'own', created_by: `agent:${agent}` });
  await appendAudit(a.dal, { actor: `agent:${agent}`, action: 'lesson.from_helper', entity: `move:${moveId}`, after: { lesson: id } });
  return 'Saved the lesson. It goes along when the owner makes a seed.';
}

/** Moves with a result and no lesson yet, for a helper to learn from. */
export async function movesToLearnFrom(dal: TenantDal): Promise<MoveRow[]> {
  const done = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'lesson.from_helper' })).map((e) => e.entity));
  return (await dal.find<MoveRow>('moves')).filter((m) => m.result && !done.has(`move:${m.id}`)).slice(0, 10);
}
