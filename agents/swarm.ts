import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { briefingBlock, activeBrief, GRANTABLE } from '../chat/briefing.ts';
import { openRoom } from '../chat/briefroom.ts';
import { stageList } from '../chat/clients.ts';
import { mayRunAutomatically, swarmLimits } from '../config/usage.ts';
import { fence } from '../config/untrusted.ts';
import { AGENT_NAME, AGENTS, type Agent } from './capabilities.ts';
import { CutOffError } from './llm.ts';
import { lessonsBrief } from './lessons.ts';
import { recordMove } from './objectives.ts';
import { memoryBlock, remember } from './own-memory.ts';
import { same, sameWork } from './similar.ts';
import { claimWorker, postState, ROSTER, runTask, startTask, TERSE, type StateKind, type TeamDeps } from './team.ts';

// The swarm (founder, 16 Nov 2026: the organisation works and learns together). The Admin always delegates; the colleagues named in the plan say whether it is the right thing and debate it
// until they agree; each then does its own part, updates the chat, and checks its own result; they report back to the Admin, discuss, and the Admin sets the next tasks. Only relevant
// colleagues are called. Afterwards every colleague writes down what it wants to remember, and the Admin keeps its overview of the whole business and names areas to grow into.
// Everything said is posted in the chat. The colleagues only read and report, as always: a preview that needs a person waits for "Do it"; nothing is sent from here.
// Limits (rounds, debate rounds, tasks in a plan) are none by default (founder, 20 Nov 2026) and come from `swarmLimits`; the loop still ends by itself when a round makes no progress.
// What the chat shows (founder, 20 Nov 2026): only who is thinking, talking to whom, doing what, and done. The words the colleagues exchange are short typed hand-offs kept in `board`, not posted.
interface PlanTask { agent: Agent; task: string; after?: Agent[] } // `after`: colleagues whose results this task needs first
const SWARM_WAIT_MS = 5 * 60_000; // how long a round waits for one colleague before carrying on without it
interface Result extends PlanTask { status: string; summary: string; ok: boolean; gaps: string }

// What a colleague posts when its job ends: the answer first, the sources it really read, and the platform's own notes. Not a form.
const update = (done: { status: string; result: { summary: string; evidence: { ref: string }[]; notes?: string[] } | null }) => {
  const r = done.result;
  if (!r) return "I couldn't finish this, and there is no result.";
  const body = r.summary.trim().slice(0, 800);
  if (done.status !== 'done') return `I couldn't finish this. ${body}`;
  return `${body}${r.evidence.length ? `
Sources: ${r.evidence.slice(0, 4).map((e) => e.ref).join(', ')}` : ''}${r.notes?.length ? `
(${r.notes.join(' ')})` : ''}`;
};
const parse = (s: string): Record<string, unknown> | null => { const m = s.match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) as Record<string, unknown> : null; } catch { return null; } };
const text = (v: unknown, n = 600) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
function tasksOf(x: Record<string, unknown> | null, max = Infinity): PlanTask[] {
  const out = new Map<Agent, PlanTask>();
  const valid = (g: Agent) => AGENTS.includes(g);
  for (const t of Array.isArray(x?.tasks) ? x.tasks as { agent?: unknown; task?: unknown; after?: unknown }[] : []) {
    const agent = text(t?.agent, 20).toLowerCase() as Agent, task = text(t?.task);
    const after = (Array.isArray(t?.after) ? t.after : []).map((g) => text(g, 20).toLowerCase() as Agent).filter((g) => valid(g) && g !== agent);
    if (valid(agent) && task.length > 5) { const was = out.get(agent); out.set(agent, { agent, task: was ? `${was.task} ${task}` : task, after: [...new Set([...(was?.after ?? []), ...after])] }); }
  }
  return [...out.values()].map((t) => ({ ...t, task: t.task.slice(0, 900) })).slice(0, max);
}
const list = (ts: PlanTask[]) => ts.map((t) => `- ${AGENT_NAME[t.agent]}: ${t.task}${t.after?.length ? ` (after ${t.after.map((g) => AGENT_NAME[g]).join(' and ')})` : ''}`).join('\n');

/** Runs one swarm in a chat, from "something came in" to "the next step waits for a person". Never throws. */
export async function runSwarm(a: Actor, deps: TeamDeps, threadId: string, trigger: string): Promise<void> {
  let calls = 0;
  const lim = await swarmLimits(a.dal), board: string[] = [], tried = new Set<string>();
  const root = await startTask(a, 'admin', `Coordinate the team: ${trigger.slice(0, 160)}`, { threadId, context: 'Case: the team works this through together in this chat.' });
  await a.dal.update('agent_tasks', { status: 'running', started_at: new Date().toISOString() }, { id: root }); // a coordinating job is not picked up by the queue
  const st = (agent: Agent, kind: StateKind, detail = '') => postState(a.dal, threadId, agent, kind, detail);
  // A colleague never says the same thing twice (founder, 23 Nov 2026): a near-identical line it posted lately is dropped, so the chat reads like people talking, not a log repeating itself.
  const say = async (agent: Agent, content: string) => {
    const recent = (await a.dal.find<{ seq: number | string; agent: string | null; role: string; content: string; label?: string | null }>('chat_messages', { thread_id: threadId })).filter((m) => m.label !== 'state' && m.role === 'agent').sort((x, y) => Number(x.seq) - Number(y.seq)).slice(-10);
    if (recent.some((m) => m.agent === agent && same(m.content, content, 0.85))) return;
    await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content, agent, thread_id: threadId });
  };
  // What each colleague said to whom, kept as it is said (a fact, a state of work, a need): at the end each of them keeps its own side of these talks in its memory.
  const convo: { from: Agent; to: Agent | 'all'; text: string }[] = [];
  const tell = (from: Agent, to: Agent | 'all', words: string) => { board.push(`${from}->${to === 'all' ? 'team' : to}: ${words}`); convo.push({ from, to, text: words }); };
  // The work already done or underway in this chat, so nobody is handed a piece twice.
  const worked = async () => {
    const ts = (await a.dal.find<{ id: string; agent: string; goal: string; status: string; result: { summary?: string } | null }>('agent_tasks', { thread_id: threadId })).filter((t) => t.id !== root && !t.goal.startsWith('Coordinate the team')).slice(-10);
    return ts.length ? `Work already done or underway in this chat (never give it out again):\n${ts.map((t) => `- ${AGENT_NAME[t.agent as Agent] ?? t.agent} (${t.status}): ${t.goal.split('\n')[0].slice(0, 100)}${t.result?.summary ? ` -> ${t.result.summary.slice(0, 150)}` : ''}`).join('\n')}\n` : '';
  };
  // Never the same piece twice, even in other words: against what was already given out and against the others in this very list.
  const fresh = async (ts: PlanTask[]) => {
    const out: PlanTask[] = [], before = [...tried].map((k) => k.slice(k.indexOf('|') + 1));
    for (const t of ts) {
      if (tried.has(`${t.agent}|${t.task}`)) continue;
      let dup = false;
      for (const other of [...before, ...out.map((o) => o.task)]) if (await sameWork(a, deps.jev, other, t.task)) { dup = true; break; }
      if (!dup) out.push(t);
    }
    return out;
  };
  const talk = async () => (await worked()) + (await a.dal.find<{ seq: number | string; role: string; agent: string | null; content: string; label?: string | null }>('chat_messages', { thread_id: threadId })).filter((m) => m.label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).slice(-8)
    .map((m) => `${m.role === 'user' ? 'Client or team member' : AGENT_NAME[m.agent as Agent] ?? 'A colleague'}: ${m.role === 'user' ? fence(m.content.slice(0, 2000)) : m.content.slice(0, 600)}`).concat(board.slice(-12)).join('\n');
  const [th] = await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId });
  const about = th?.client_id ? (await a.dal.find<{ name: string }>('counterparties', { id: th.client_id }))[0]?.name : undefined;
  // One colleague speaking: a single model call in its own voice, with its own memory. Returns '' if the model cannot be reached.
  const voiceRaw = async (agent: Agent, step: string, instruction: string): Promise<Record<string, unknown> | null> => {
    try {
      await st(agent, 'thinking');
      const system = `You are the ${AGENT_NAME[agent]}, one of six colleagues who run this business together (${ROSTER}). The Admin coordinates. Speak up honestly, including to disagree: the team decides better together. ${TERSE} Today's date is ${new Date().toISOString().slice(0, 10)}.${await memoryBlock(a.dal, agent)}\n${await briefingBlock(a.dal, threadId)}${step === 'PLAN' ? `\n${await lessonsBrief(a)}` : ''}`;
      const ask = `Step ${step}.\nThe chat so far:\n${await talk()}\n\n${instruction}\nReply with JSON only.`;
      // A model that spends its allowance thinking comes back with nothing (CutOffError): one retry with room to think, as the briefing room does (21 Nov). Found live on 22 Nov: the Admin's DECIDE step failed this way and its question to the owner was lost.
      const r = await deps.brain({ system, messages: [{ role: 'user', content: ask }], tools: [], maxTokens: 1500 }).catch(async (e) => { if (e instanceof CutOffError) return deps.brain({ system, messages: [{ role: 'user', content: ask }], tools: [], maxTokens: 6000 }); throw e; });
      calls++;
      const out = parse(r.content);
      if (process.env.SWARM_DEBUG) console.log(`SWARM ${agent} ${step}:`, r.content.slice(0, 700));
      if (out) return out;
      // The reply was not usable JSON (cut off, or wrapped in talk): one more try, shorter, before giving up on this step.
      const again = await deps.brain({ system, messages: [{ role: 'user', content: ask }, { role: 'assistant', content: r.content.slice(0, 1500) }, { role: 'user', content: 'That was not valid or complete JSON. Reply again, much shorter, with the JSON object only.' }], tools: [], maxTokens: 2500 });
      calls++;
      return parse(again.content);
    } catch (e) { if (process.env.SWARM_DEBUG) console.log(`SWARM ${agent} ${step} FAILED:`, e instanceof Error ? e.message.slice(0, 300) : e); return null; }
  };
  // The chat shows what the colleagues think and say to each other (founder, 21 Nov 2026): their short words are posted under their own name; the state rows still feed the live view.
  const voice = async (agent: Agent, step: string, instruction: string): Promise<Record<string, unknown> | null> => {
    const o = await voiceRaw(agent, step, instruction);
    const words = step === 'PLAN' || step === 'REVISE' ? text(o?.note, 200) : step === 'DEBATE' ? [text(o?.say, 200), text(o?.change, 200)].filter(Boolean).join(' - ') : step === 'CHECK' ? text(o?.gaps, 200) : '';
    if (words) await say(agent, words);
    return o;
  };
  const stop = async () => !(await mayRunAutomatically(a.dal));
  let summary = 'The team did not need to do anything.', waiting = '';
  try {
    const stages = (await stageList(a)).join(' → ');
    // 1. The Admin decides what the team does.
    const planAsk = `${trigger}\nThe business moves clients through these stages, in order: ${stages}. Decide what the team should do now, from what you know of the business. First read the chat: never plan again what is already done or waiting there (a quote or reply preview waiting for "Do it", an approved quote, a sent message), and never ask the person again what they already answered (an email address, a price, a currency); when the chat shows previews waiting, the next step is theirs, so plan nothing more for it. Always give tasks for everything the team can do without a person (look through the records, research, work out figures, prepare drafts); ask the person only for what is still missing after that, never instead of working. When the trigger is a client's email, ALWAYS include a task for Sales to acknowledge it: prepare a short written reply with prepare_preview (kind reply) that thanks them, says what happens next and asks for anything still missing, without inventing prices, dates or promises (it waits for a person's "Do it"). Work already done or underway is listed above: never hand out the same piece twice, to the same colleague or to another, and never repeat an instruction already given. First think about what this task really requires, then name only the colleagues whose own skill that needs. Never bring someone in to look busy or to have a say: if you can do your own part yourself, do it as the Admin, and one or two colleagues (or just you) is often right. Start every task with one short, specific sentence (under 100 characters) saying exactly what to do, for example "Find three suppliers of item-one and list their prices."; put any detail after it. Every task must be something that colleague is actually needed for (as many tasks as the work needs and none as filler; put work in order with "after" when one task needs another colleague's result, otherwise tasks run side by side; colleagues: research, sales, marketing, admin, secretary). The person should not have to type in the chat: never ask them to tell you what the records, the chat or the team can find out, and never ask them to type a line for you to act on. Ask only for what the law or a signature, money, a commitment or an identity needs, as one plain yes or no. Put your own suggested answer inside the question so one tap accepts it (for example "Quote 500 item-one at 25% over the 4 USD cost? My suggestion: yes, 25%"); when a price is missing, suggest one from the cost on record and the business's earlier quotes, never leave it open. Choose how the team works: \"direct\" (you hand each colleague its own piece and they report back to you, building on each other's results where a task has \"after\"; right for clear work) or \"group\" (the colleagues first debate the plan together; right when the approach is unclear, they may disagree, or the person asks to plan or discuss with the team).  Readiness check: before you start, list what the whole goal will need (facts, permissions, limits, how success is measured, when to stop) and fill in everything you can from the briefing, memory, the records and earlier results. ONLY for a goal that will take hours, days or weeks, and only if no briefing is in force and something that matters is still unknown, add a \"briefing\": ONE batch with every open question from all colleagues, each with a sensible suggested default so the person can just accept, and say which of these kinds of step the team may do by itself while the goal runs (${GRANTABLE.join(", ")}, never written replies) and a limit per item for money kinds (leave 0 if you cannot suggest one). A short job never needs a briefing; asking is the last resort, not the first move. Reply {"note":"the approach, under 20 words","shape":"direct or group","briefing":{"goal":"...","days":7,"questions":[{"ask":"...","default":"..."}],"allow":["kinds"],"limit":0} (omit unless needed),"tasks":[{"agent":"...","task":"one clear task","after":["a colleague whose result this task needs first; omit if none"]}],"needs_person":"a question or decision only a person can give, or empty"}.`;
    let plan = await voice('admin', 'PLAN', planAsk);
    if (!plan) plan = await voice('admin', 'PLAN', planAsk); // a planning call that failed or came back unreadable is tried once more
    if (!plan) { // still nothing: say so, never go quiet (found live, 22 Nov: the case did nothing and said nothing)
      await appendAudit(a.dal, { actor: 'system:swarm', action: 'swarm.plan_failed', entity: `thread:${threadId}` }).catch(() => undefined);
      waiting = 'I could not work out a plan just now, so nothing has been started. Send the client\'s message again, or tell me what to do first.';
    }
    let tasks = await fresh(tasksOf(plan, lim.tasks));
    const group = text(plan?.shape, 10).toLowerCase() !== 'direct'; // a group discussion is the default only when the Admin did not say otherwise; one colleague has no one to debate with
    if (tasks.length) await say('admin', list(tasks));
    tell('admin', 'all', `plan: ${text(plan?.note, 200)} | ${list(tasks).replace(/\n/g, ' ')}`);
    waiting = text(plan?.needs_person) || waiting;
    // A goal that will run a long time starts with ONE briefing (an Inbox card) instead of a trickle of questions; the team waits for it, and the sweep restarts the work once it is answered.
    const bf = plan?.briefing as { goal?: unknown; days?: unknown; questions?: unknown; allow?: unknown; limit?: unknown } | undefined;
    if (bf && typeof bf === 'object' && !(await activeBrief(a.dal, threadId))) {
      const questions = (Array.isArray(bf.questions) ? bf.questions as { ask?: unknown; default?: unknown }[] : []).map((q) => ({ key: '', ask: text(q?.ask, 300), default: text(q?.default, 300) || 'yes' })).filter((q) => q.ask);
      const allow = (Array.isArray(bf.allow) ? bf.allow : []).map((k) => text(k, 30)).filter((k) => (GRANTABLE as readonly string[]).includes(k));
      const asked = questions.map((q, i) => `${i + 1}) ${q.ask} (my suggestion: ${q.default})`).join('\n') + (allow.length ? `\nWhile this runs I suggest the team may do by itself: ${allow.join(', ')}.` : '');
      if (questions.length && (await openRoom(a, deps, threadId, text(bf.goal, 300) || trigger.slice(0, 120), { asks: [{ agent: 'admin', question: asked }] })).open) { // the briefing room opens: the Admin's questions wait there, the others read the goal
        tasks = []; waiting = 'there is a briefing for this goal in your Inbox. One tap accepts my suggested answers, or change them first, and the team starts.';
      }
    }
    let dry = 0; // rounds in a row in which nobody finished anything: the swarm stops by itself, caps or none
    for (let round = 1; round <= lim.rounds && tasks.length && dry < 2 && !(await stop()); round++) {
      // 2. Debate until everyone involved agrees (or the Admin decides, saying who still disagrees).
      let agreed = !group || round > 1 || tasks.length < 2; // direct work, a later round, or a single colleague: no debate
      for (let d = 1; d <= lim.debate && !agreed; d++) {
        const views = await Promise.all(tasks.map(async (t) => ({ t, v: await voice(t.agent, 'DEBATE', `The Admin proposes this plan:\n${list(tasks)}\nIs it the right thing to do? Is your own part right, clear and possible with your tools? Reply {"stance":"agree" or "object","say":"under 15 words","change":"what you would change, if you object"}`) })));
        for (const { t, v } of views) { await st(t.agent, 'talking', 'admin'); tell(t.agent, 'admin', `${text(v?.stance, 10).toLowerCase() === 'object' ? 'object' : 'agree'} ${text(v?.say, 120)}`); }
        const objections = views.filter(({ v }) => text(v?.stance, 10).toLowerCase() === 'object');
        agreed = !objections.length;
        if (!agreed && d < lim.debate) {
          plan = await voice('admin', 'REVISE', `Your colleagues object:\n${objections.map(({ t, v }) => `${AGENT_NAME[t.agent]}: ${text(v?.say, 300)} (would change: ${text(v?.change, 300)})`).join('\n')}\nDecide the plan now. Reply {"note":"what you changed and why","tasks":[{"agent":"...","task":"...","after":["optional"]}]}`);
          const revised = tasksOf(plan, lim.tasks);
          if (revised.length && list(revised) === list(tasks)) agreed = true; // nothing changed: more debate cannot help
          if (revised.length) tasks = revised;
          tell('admin', 'all', `revised: ${list(tasks).replace(/\n/g, ' ')}`);
        } else if (!agreed) tell('admin', 'all', `decides; still disagree: ${objections.map(({ t, v }) => `${t.agent} (${text(v?.say, 120)})`).join('; ')}`);
      }
      // 3. Each colleague does its own part, tells the chat, and checks its own result.
      const agreedPlan = list(tasks), before = await talk();
      const run = async (t: PlanTask, earlier: string): Promise<Result> => {
        const id = await startTask(a, t.agent, `${t.task}\n\nThe team agreed this plan:\n${agreedPlan}\nDo your own part only; the Admin collects the reports.${earlier ? `\n\nWhat your colleagues have already found, for you to build on:\n${earlier}` : ''}`, { parentId: root, threadId, context: `Case: part of the team's plan.\n\nThe chat so far:\n${before}` });
        await claimWorker(a.dal, t.agent, id);
        tried.add(`${t.agent}|${t.task}`);
        // Every piece of a client's case is a move toward that client's goal (their next stage): what follows it in the records decides whether it worked, so the team learns from results, not from its own say-so.
        if (th?.client_id) await recordMove(a.dal, { objective_id: null, task_id: id, client_id: th.client_id, what: t.task, why: 'client case' }).catch(() => undefined);
        await st('admin', 'talking', t.agent);
        await st(t.agent, 'doing', t.task);
        const done = await runTask(a, deps, id, 1);
        await say(t.agent, update(done)); // each colleague tells the chat what it found, also when the team had moved on
        const chk = await voice(t.agent, 'CHECK', `You were asked: "${t.task}". Your result: ${done.result?.summary ?? '(none)'}. Check it yourself: is it complete, and does it rest on what you really read? Reply {"ok":true or false,"gaps":"what is missing or unsure, or empty","facts":["up to 3 short facts you now know that the others can use, each with its [ref] if you have one"],"needs":"what you need from a named colleague, or empty"}`);
        const ok = done.status === 'done' && chk?.ok !== false, gaps = text(chk?.gaps, 300);
        const facts = (Array.isArray(chk?.facts) ? chk.facts as unknown[] : []).map((f) => text(f, 200)).filter(Boolean).slice(0, 3), needs = text(chk?.needs, 200);
        tell(t.agent, 'admin', `${ok ? 'ok' : 'NOT ok'} ${(done.result?.summary ?? '').slice(0, 300)}${done.result?.evidence.length ? ` [${done.result.evidence.slice(0, 4).map((e) => e.ref).join(', ')}]` : ''}${gaps ? ` gaps: ${gaps}` : ''}${facts.length ? ` knows: ${facts.join('; ')}` : ''}${needs ? ` needs: ${needs}` : ''}`);
        await st(t.agent, ok ? 'done' : 'stuck', ok ? '' : gaps || t.task);
        return { ...t, status: done.status, summary: done.result?.summary ?? '', ok, gaps };
      };
      // In waves: a task that needs a colleague's result waits for it; the rest run side by side. One slow colleague (a browser job can take many minutes) does not hold the round up: the team
      // carries on without it, and what it finds is posted in the chat when it comes.
      const results: Result[] = [], late = new Set<Agent>();
      let todo = [...tasks];
      while (todo.length) {
        const have = new Set(results.map((r) => r.agent));
        let ready = todo.filter((t) => (t.after ?? []).every((g) => have.has(g) || !todo.some((x) => x.agent === g)));
        if (!ready.length) ready = todo; // a loop of waiting is never allowed to stall the team
        todo = todo.filter((t) => !ready.includes(t));
        const earlier = results.map((r) => `${AGENT_NAME[r.agent]}: ${r.summary.slice(0, 300)}`).join('\n');
        results.push(...await Promise.all(ready.map(async (t): Promise<Result> => {
          const work = run(t, earlier), slow = Symbol('slow');
          const first = await Promise.race([work, new Promise<typeof slow>((ok) => setTimeout(() => ok(slow), deps.delegateWaitMs ?? SWARM_WAIT_MS))]);
          if (first !== slow) return first;
          void work.catch(() => undefined);
          late.add(t.agent);
          await st(t.agent, 'doing', 'still working, will post when done');
          return { ...t, status: 'running', summary: 'Still working; its result will be posted in the chat when it is done.', ok: false, gaps: 'not finished yet' };
        })));
      }
      // 4. They report to the Admin, discuss, and the Admin sets what comes next.
      const decision = await voice('admin', 'DECIDE', `Your colleagues reported:\n${results.map((r) => `${AGENT_NAME[r.agent]} (${r.ok ? 'complete' : 'NOT complete'}): ${r.summary.slice(0, 400)}${r.gaps ? ` Gaps: ${r.gaps}` : ''}`).join('\n')}\nDecide. The person should not have to type: ask for what only a person can give (law, signature, money, commitment, identity) as one plain yes or no, never for something the team can do or find. Put your own suggested answer inside the question so one tap accepts it (for example "Quote 500 item-one at 25% over the 4 USD cost? My suggestion: yes, 25%"); when a price is missing, suggest one from the cost on record and the business's earlier quotes, never leave it open. Your question reaches the owner in a briefing room, where they answer by voice or text and then end the briefing: it is a question to answer, never a button; do not mention "Do it", "Not this", previews or cards in it, and ask only what you need answered now. Reply {"summary":"what we now know and have done, one or two short plain sentences for the person","next":[{"agent":"...","task":"...","after":["optional"]}],"needs_person":"what only a person can decide or provide, or empty"}. Never give out a piece that is already done or underway, to anyone. Add next tasks only if they clearly follow, are not repeats of finished work, and need that colleague's skill; do not bring anyone in for the sake of it. A colleague that did not finish is yours to re-plan: try again smaller, give it to someone else, or name it as a person's job.`);
      // If the Admin's summary could not be read, never say nothing happened: show what each colleague found, in their own words.
      summary = text(decision?.summary, 1500) || `I could not write a proper summary, so here is what each of us found. ${results.map((r) => `${AGENT_NAME[r.agent]}: ${r.summary.slice(0, 260)}${r.ok ? '' : ' (not complete)'}`).join(' ')}`;
      waiting = text(decision?.needs_person);
      if (waiting) await openRoom(a, deps, threadId, waiting.slice(0, 120), { asks: [{ agent: 'admin', question: waiting }], quiet: true }); // the question waits in the briefing room: tap the Admin, answer, End
      await st('admin', 'done');
      await say('admin', summary);
      dry = results.some((r) => r.ok) ? 0 : dry + 1;
      tasks = await fresh(tasksOf({ tasks: decision?.next }, lim.tasks)); // never the same job twice, and never the same piece in other words
      if (!tasks.length || round >= lim.rounds || waiting) tasks = [];
      else tell('admin', 'all', `next: ${list(tasks).replace(/\n/g, ' ')}`);
    }
    if (waiting) await say('admin', `I need you on this: ${waiting}`);
    // 5. What each colleague takes away, and the Admin's overview of the whole business.
    const involved = [...new Set<Agent>((await a.dal.find<{ agent: string; parent_id: string | null }>('agent_tasks', { parent_id: root })).map((t) => t.agent as Agent))];
    await Promise.all(involved.filter((g) => g !== 'admin').map(async (g) => { const v = await voice(g, 'REMEMBER', `What from this should you remember for next time (about this client, the business, or how the team works best)? One short line, only what you will need. Reply {"note":"..."}`); await remember(a.dal, g, 'note', text(v?.note, 400), about); }));
    // Each colleague keeps its own side of what was said between them, as it was said (no model writes this): next time it does not ask again for what it was already told.
    const digest = (g: Agent, ls: typeof convo) => { const out: string[] = []; let n = 0; for (const c of [...ls].reverse()) { const l = (c.from === g ? `I told ${c.to === 'all' ? 'the team' : AGENT_NAME[c.to]}: ${c.text}` : `${AGENT_NAME[c.from]} told ${c.to === g ? 'me' : 'the team'}: ${c.text}`).slice(0, 380); if (n + l.length > 380) break; out.unshift(l); n += l.length + 3; } return out.join(' | '); };
    for (const g of new Set<Agent>([...involved, 'admin'])) { const mine = convo.filter((c) => c.from === g || c.to === g || c.to === 'all'); if (mine.length) await remember(a.dal, g, 'talk', digest(g, mine), about); }
    const ov = await voice('admin', 'OVERVIEW', `Rewrite your overview of the whole business in at most 6 short lines (what it sells, its clients and suppliers, what goes well, what is stuck), from your previous overview and what just happened. Then name up to 3 areas the business could grow into, each with a short reason. Reply {"overview":"...","expansion":["..."]}`);
    if (text(ov?.overview, 1500)) await remember(a.dal, 'admin', 'overview', text(ov?.overview, 1500));
    const grow = Array.isArray(ov?.expansion) ? (ov!.expansion as unknown[]).map((x) => text(x, 240)).filter(Boolean).slice(0, 3) : [];
    if (grow.length) await say('admin', `A few ideas for growth, if you want them:\n${grow.map((g) => `- ${g}`).join('\n')}`);
    await a.dal.update('agent_tasks', { status: 'done', finished_at: new Date().toISOString(), model_calls: calls, result: { summary, evidence: [] } }, { id: root });
  } catch (e) {
    const why = String(e instanceof Error ? e.message : e).slice(0, 200);
    await say('admin', `The team could not finish this: ${why}. Nothing was changed.`).catch(() => undefined);
    await a.dal.update('agent_tasks', { status: 'failed', finished_at: new Date().toISOString(), model_calls: calls, result: { summary: `The team could not finish: ${why}`, evidence: [] } }, { id: root }).catch(() => undefined);
  }
  await appendAudit(a.dal, { actor: 'system:swarm', action: 'swarm.done', entity: `chat_thread:${threadId}`, after: { calls, waiting: !!waiting } }).catch(() => undefined);
}

/** Starts a swarm in the background. */
export const startSwarm = (a: Actor, deps: TeamDeps, threadId: string, trigger: string): void => void runSwarm(a, deps, threadId, trigger).catch((e) => { if (process.env.SWARM_DEBUG) console.log("SWARM", e); });
