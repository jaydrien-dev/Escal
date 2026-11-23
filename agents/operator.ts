import { createHash } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { OPERATOR_FIRST_CUSTOMERS_EVERY_DAYS, OPERATOR_EVERY_MINUTES, OPERATOR_MAX_JOBS, OPERATOR_MEETING_EVERY_DAYS, OPERATOR_MEETING_MAX, OPERATOR_QUOTE_QUIET_DAYS, OPERATOR_RETRY_ONCE_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { backfillTalks } from './own-memory.ts';
import { mayRunAutomatically } from '../config/usage.ts';
import { AGENTS, type Agent } from './capabilities.ts';
import { allPaused } from './core.ts';
import type { Brain } from './llm.ts';
import { activeObjectives, movesToLearnFrom, objectivesBrief, recordMove, sweepMoveEvents, sweepMoveReplies } from './objectives.ts';
import { startTask } from './team.ts';

// The operator (founder, 16 Nov 2026: "a proactive operator, not a tool"). Once an hour per business it looks at the whole business, decides the few most useful things to do
// next, and starts them as helpers' jobs without anyone asking. It checks its own earlier jobs and retries a failure once. It never sends, approves or changes a record itself: the
// jobs it starts are the same as any job (read and report; anything that leaves the business, or touches money, a commitment or an identity, still waits for "Do it").
const DAY = 86_400_000;
interface Task { thread_id: string | null; id: string; agent: string; goal: string; status: string; context: string | null; created_at: Date | string; parent_id: string | null }
const mine = (t: Task) => (t.context ?? '').startsWith('Operator:');
const keyOf = (goal: string) => createHash('sha256').update(goal.toLowerCase().replace(/\W+/g, ' ').trim()).digest('hex').slice(0, 16);

export async function adminActor(dal: TenantDal): Promise<Actor | null> {
  const [m] = await dal.find<{ profile_id: string }>('memberships', { role: 'admin' });
  return m ? ({ dal, profileId: m.profile_id, role: 'admin', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor : null;
}

/** A plain picture of the business, from records only. The helpers read the memory themselves when they do the job. */
export async function snapshot(dal: TenantDal, now: Date): Promise<string> {
  const rows = <T,>(table: string) => dal.find<T>(table);
  const clients = await rows<{ name: string; stage: string | null; type: string }>('counterparties');
  const quotes = await rows<{ status: string }>('quotes');
  const approvals = await rows<{ status: string }>('approvals');
  const alerts = (await rows<{ summary: string; status: string }>('loop_alerts')).filter((x) => x.status === 'open');
  const tasks = (await rows<Task>('agent_tasks')).filter((t) => now.getTime() - +new Date(t.created_at) < 7 * DAY && !t.parent_id);
  const count = (xs: { status: string }[]) => Object.entries(xs.reduce<Record<string, number>>((o, x) => ({ ...o, [x.status]: (o[x.status] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const mandate = ((await rows<{ settings: { mandate?: string } | null }>('organisations'))[0]?.settings?.mandate ?? '').trim();
  return [
    `Mandate (what this business is for and what it is aiming at): ${mandate || 'not written yet; so first find out what the business does from its memory and records'}`,
    `Clients: ${clients.filter((c) => c.type === 'client').map((c) => `${c.name} (${c.stage ?? 'first stage'})`).slice(0, 40).join('; ') || 'none'}`,
    `Suppliers: ${clients.filter((c) => c.type === 'supplier').map((c) => c.name).slice(0, 40).join('; ') || 'none'}`,
    `Quotes: ${count(quotes)}. Approval cards: ${count(approvals)}.`,
    `Open alerts: ${alerts.map((x) => x.summary).slice(0, 15).join(' | ') || 'none'}`,
    `Jobs in the last 7 days (do not repeat these): ${tasks.map((t) => `[${t.agent}, ${t.status}] ${t.goal.slice(0, 120)}`).slice(0, 30).join(' | ') || 'none'}`,
  ].join('\n');
}

const SYSTEM = `You ARE the business: you run it, and its owner only steers and handles what the law or a signature requires. You do not do each task yourself; you decide which jobs the helpers start next, so that the business pursues its mandate (given below) and keeps itself moving: leads followed up, quotes made, orders placed, deliveries tracked, payments chased, documents and renewals kept, gaps closed.
The helpers: ${AGENTS.join(', ')}. A job is read-and-report work: look through the business's records and memory, research public sources, find what is missing, expiring, stuck or unanswered, prepare drafts and plans. Helpers never send anything outside or change money, commitments or identities by themselves; people approve those.
Reply with ONLY a JSON array of at most ${OPERATOR_MAX_JOBS} items: [{"agent":"<helper>","client":"<exact client name if the job is about one client, else omit>","goal":"<one or two plain sentences saying exactly what to find or prepare>","objective":<number of the objective it serves, when objectives are listed>,"why":"<one short sentence: why this, given what came of earlier moves>"}].
Pick only jobs that would clearly help now and are not already done or running (the list of recent jobs is given). For a job about one client that needs more than one kind of work, give it to admin: it brings the other helpers in and they discuss and plan in that client's chat, which the team reads as a report of what was done. If objectives are listed, every job names the one it serves and a job without one is dropped. Repeat what worked, stop what failed, and say so in "why". A move marked unknown has no result yet: do not count it as success, and do not repeat it. If nothing is worth doing, reply [].`;

export function parsePlan(text: string, objectives = 0): { agent: Agent; goal: string; client?: string; objective?: number; why?: string }[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    return (JSON.parse(m[0]) as unknown[]).flatMap((x) => {
      const o = x as { agent?: unknown; goal?: unknown; client?: unknown; objective?: unknown; why?: unknown };
      const n = Number(o?.objective);
      if (objectives > 0 && !(Number.isInteger(n) && n >= 1 && n <= objectives)) return []; // with objectives set, a job that serves none is dropped
      return typeof o?.goal === 'string' && o.goal.trim().length > 10 && o.goal.length <= 600 && AGENTS.includes(o.agent as Agent) ? [{ agent: o.agent as Agent, goal: o.goal.trim(), ...(typeof o.client === 'string' && o.client.trim() && { client: o.client.trim() }), ...(objectives > 0 && { objective: n }), ...(typeof o.why === 'string' && o.why.trim() && { why: o.why.trim().slice(0, 300) }) }] : [];
    }).slice(0, OPERATOR_MAX_JOBS);
  } catch { return []; }
}

/** One pass. Returns how many jobs it started. Never throws. */
export async function sweepOperator(dal: TenantDal, brain: Brain | undefined, now = new Date()): Promise<number> {
  if (!brain || process.env.OPERATOR_OFF === '1' || (await allPaused(dal))) return 0;
  const a = await adminActor(dal);
  if (!a) return 0;
  const audit = await dal.find<{ action: string; at: Date | string; after: { key?: string } | null }>('audit_log');
  const lastPass = Math.max(0, ...audit.filter((e) => e.action === 'operator.pass').map((e) => +new Date(e.at)));
  if (now.getTime() - lastPass < OPERATOR_EVERY_MINUTES * 60_000) return 0;
  if (!(await mayRunAutomatically(dal, now))) return 0;

  await backfillTalks(dal).catch(() => undefined); // conversations of earlier chats, once, from the records
  let started = 0;
  const note: Record<string, unknown> = { events: await sweepMoveEvents(dal, now), replies: await sweepMoveReplies(dal, now) };
  // 1. self-check: a job of its own that failed or stopped is tried once more (never a third time).
  const tasks = (await dal.find<Task>('agent_tasks')).filter((t) => !t.parent_id && mine(t));
  const tried = new Set(audit.filter((e) => e.action === 'operator.queued').map((e) => e.after?.key));
  const retries = tasks.filter((t) => (t.status === 'failed' || t.status === 'stopped') && now.getTime() - +new Date(t.created_at) < OPERATOR_RETRY_ONCE_DAYS * DAY && !tried.has(`retry:${t.id}`));
  for (const t of retries.slice(0, OPERATOR_MAX_JOBS)) {
    await startTask(a, t.agent as Agent, t.goal, { context: 'Operator: second try after the first did not finish.', priority: 3, threadId: t.thread_id ?? undefined });
    await appendAudit(dal, { actor: 'system:operator', action: 'operator.queued', entity: `agent_task:${t.id}`, after: { key: `retry:${t.id}`, agent: t.agent } });
    started++;
  }
  note.retried = started;

  // 2. look at the whole business and decide what is worth doing next (one model call, counted against the daily ceiling).
  let plan: ReturnType<typeof parsePlan> = [];
  const objs = await activeObjectives(dal);
  try {
    const r = await brain({ system: SYSTEM, messages: [{ role: 'user', content: [await snapshot(dal, now), await objectivesBrief(dal, now)].filter(Boolean).join('\n') }], tools: [], maxTokens: 1500 });
    plan = parsePlan(r.content, objs.length);
    await appendAudit(dal, { actor: 'system:operator', action: 'operator.planned', entity: 'operator:pass', after: { calls: 1, proposed: plan.length } });
  } catch (e) { note.error = String(e instanceof Error ? e.message : e).slice(0, 200); }

  // 3. start them, once each: the same job text is not started twice inside a week.
  const recent = new Set((await dal.find<Task>('agent_tasks')).filter((t) => now.getTime() - +new Date(t.created_at) < 7 * DAY).map((t) => keyOf(t.goal)));
  for (const p of plan) {
    if (recent.has(keyOf(p.goal))) continue;
    // A job about one client reports in that client's chat, in the helper's own words (the chat is the AI telling the team what it did).
    const cid = p.client ? (await dal.find<{ id: string; name: string }>('counterparties', { type: 'client' })).find((c) => c.name.toLowerCase() === p.client!.toLowerCase())?.id : undefined;
    const threadId = cid ? (await dal.find<{ id: string }>('chat_threads', { client_id: cid }))[0]?.id : undefined;
    const obj = p.objective ? objs[p.objective - 1] : undefined;
    const id = await startTask(a, p.agent, p.goal, { context: `Operator: started by the operator, not asked for by a person.${obj ? ` It serves the objective: ${obj.title}.` : ''}`, priority: 3, threadId });
    if (obj) await recordMove(dal, { objective_id: obj.id, task_id: id, client_id: cid, what: p.goal, why: p.why });
    await appendAudit(dal, { actor: 'system:operator', action: 'operator.queued', entity: `agent_task:${id}`, after: { key: keyOf(p.goal), agent: p.agent } });
    started++;
  }
  // 3b. habits that need no model to decide (Session 30): learn from moves that have a result; propose a call for a quote nobody has answered.
  started += await startHabits(dal, a, audit, now);
  // 4. verify: the jobs are read back from the records before the pass counts as done.
  const back = (await dal.find<Task>('agent_tasks')).filter((t) => mine(t) && t.status === 'queued').length;
  await appendAudit(dal, { actor: 'system:operator', action: 'operator.pass', entity: 'operator:pass', after: { started, waiting: back, ...note } });
  return started;
}

/**
 * Two things the operator starts by itself on fixed rules, so they do not depend on the model remembering to. Both only start a helper's job (read and report); the job itself can prepare a card
 * and nothing more. (1) A helper writes a lesson from every move that has a result, once a day. (2) A client whose sent quote has had no word for a few days: the Secretary looks at the calendar and
 * proposes one short call, only when a calendar is connected and nothing is already booked with them; the event is a card that waits for "Do it".
 */
async function startHabits(dal: TenantDal, a: Actor, audit: { action: string; entity?: string; at: Date | string; after: { key?: string } | null }[], now: Date): Promise<number> {
  let n = 0;
  const day = now.toISOString().slice(0, 10), queued = audit.filter((e) => e.action === 'operator.queued');
  if ((await movesToLearnFrom(dal)).length && !queued.some((e) => e.after?.key === `learn:${day}`)) {
    const id = await startTask(a, 'admin', 'Some moves the business made now have a result. Call write_lesson with no arguments to list them, then write one short lesson for each (what KIND of thing was tried, in general words, no names or figures). Do not write a lesson for a move that is not on the list.', { context: 'Operator: a standing habit, not asked for by a person.', priority: 3 });
    await appendAudit(dal, { actor: 'system:operator', action: 'operator.queued', entity: `agent_task:${id}`, after: { key: `learn:${day}`, agent: 'admin' } });
    n++;
  }
  // First customers (founder, 22 Nov 2026: Facebook first, then Instagram, TikTok and Google Ads; "however you want to market"). A business that is running and has no client yet gets one Marketing job a week that
  // finds where its customers can be found (public pages it opens and cites) and PREPARES a post and outreach for approval. It never posts: "Do it" does, with sending on and the page's keys set. One at a time.
  if (!queued.some((e) => e.after?.key?.startsWith('firstcust:') && now.getTime() - +new Date(e.at) < OPERATOR_FIRST_CUSTOMERS_EVERY_DAYS * DAY)) {
    const { stageOf } = await import('../plan/plan.ts');
    const noClients = !(await dal.find('counterparties', { type: 'client' })).length;
    const waitingPost = (await dal.find<{ status: string }>('approvals', { step: 'post_draft' })).some((x) => x.status === 'pending' || x.status === 'escalated');
    if (noClients && !waitingPost && (await stageOf(a)) === 'running') {
      const goal = 'The business is running and has no client yet. Read the business plan (who the customers are, what is offered). Find where those people can be reached, using public pages you open and cite; never invent a fact, a result or a promise of income. Then PREPARE for approval: one short post for the business page (save_post_draft, channel facebook_post) and a short outreach list with a first message for each place or group (save_marketing_doc). Nothing is posted or sent by you: a person says Do it.';
      const id = await startTask(a, 'marketing', goal, { context: 'Operator: started by the operator, not asked for by a person.', priority: 3 });
      await appendAudit(dal, { actor: 'system:operator', action: 'operator.queued', entity: `agent_task:${id}`, after: { key: `firstcust:${day}`, agent: 'marketing' } });
      n++;
    }
  }
  const calendar = (await dal.find<{ calendars: unknown[] }>('workplace_accounts')).some((w) => Array.isArray(w.calendars) && w.calendars.length > 0);
  if (!calendar) return n;
  const clients = new Map((await dal.find<{ id: string; name: string; stage: string | null; type: string }>('counterparties', { type: 'client' })).map((c) => [c.id, c]));
  const finished = new Set(['Paid', 'Closed', 'Lost']);
  let made = 0;
  // A quote carries no date of its own: its age is the day it was approved, from the audit log. One with no such record is skipped, never guessed.
  const approvedAt = new Map(audit.filter((e) => e.action === 'quote.approved').map((e) => [(e.entity ?? '').slice(6), +new Date(e.at)]));
  for (const q of (await dal.find<{ id: string; client_id: string; status: string }>('quotes')).filter((x) => x.status === 'sent' && approvedAt.has(x.id) && now.getTime() - approvedAt.get(x.id)! > OPERATOR_QUOTE_QUIET_DAYS * DAY)) {
    const c = clients.get(q.client_id);
    if (!c || finished.has(c.stage ?? '') || made >= OPERATOR_MEETING_MAX) continue;
    const key = `meet:${q.client_id}`;
    if (queued.some((e) => e.after?.key === key && now.getTime() - +new Date(e.at) < OPERATOR_MEETING_EVERY_DAYS * DAY)) continue;
    const threadId = (await dal.find<{ id: string }>('chat_threads', { client_id: q.client_id }))[0]?.id;
    const goal = `${c.name}'s quote was sent more than ${OPERATOR_QUOTE_QUIET_DAYS} days ago and there has been no word. Look at the calendar. If a meeting with ${c.name} is already on it, say so and prepare nothing. Otherwise find a free slot in the next week with find_free_slots and propose one short call with add_calendar_event (it only prepares a card that waits for "Do it").`;
    const id = await startTask(a, 'secretary', goal, { context: 'Operator: started by the operator, not asked for by a person.', priority: 3, threadId });
    await appendAudit(dal, { actor: 'system:operator', action: 'operator.queued', entity: `agent_task:${id}`, after: { key, agent: 'secretary' } });
    made++; n++;
  }
  return n;
}
