import { AccountError, type Actor } from '../accounts/accounts.ts';
import { listCurrent, type Item } from '../memory/memory.ts';
import { brief } from './brief.ts';
import { lessonsBrief } from './lessons.ts';
import { answerWithTools } from './chatloop.ts';
import { appendAudit } from '../audit/audit.ts';
import { writeChecked, type Checked } from './checks.ts';
import { AGENT_NAME, emit, gate, type Agent } from './core.ts';
import { chosenStage, ideaMode } from '../plan/plan.ts';
import { IDEATION_RULES, PLAN_RULES, PLAYBOOK, SURPRISE_RULES } from '../strategy/playbook.ts';
import { runResearch, startResearch } from './research.ts';
import { agentResearcher, inSlot, startFromChat, type TeamDeps } from './team.ts';
import { earlier, type Writer } from './writer.ts';

// Chat for the helpers (sales and service, admin, marketing) and research.
// Planning (the Admin helper's workspace) has its own chat code. Chat reads and drafts only: this file
// imports no connector and no sender, and every change still has to go through an approval card.

const FOCUS: Partial<Record<Agent, string>> = {
  sales: 'enquiries, quotes, incoming client messages, replies and deliveries',
  admin: 'documents, deadlines, filing, questions from the team about how things work here, and planning the business',
  secretary: 'meetings, minutes, action items, follow-ups, finding a time and what is on today',
  marketing: 'briefs and content drafts',
  accounting: 'payments, costs, bills, taxes and above all deadlines',
};
const rules = (agent: Agent) => `You are the ${AGENT_NAME[agent]} for a business, helping with ${FOCUS[agent] ?? 'its area'}. You can only read and draft: you cannot send, change or approve anything, `
  + 'and anything that goes out or changes a record needs a person to approve it. The only facts you may state about this business are the ones listed under "What the business has on record" and, in a client session, under "Notes in this client session".'
  + 'Say how each one is labelled (verified or not). If what is asked is not there, say it is not on record and suggest which document to add. Never guess. Use plain English.';

// Every agent reads the whole shared memory (founder, 6 Nov 2026), whatever its kind. Facts only, and only current ones: a proposal, a conflict or a
// superseded value is never shown. Restricted items follow listItems; whatever a privacy rule keeps out is not there.
const MAX_FACTS = 20;

async function onRecord(a: Actor, agent: Agent, text: string) {
  const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const score = (i: Item) => { const k = `${i.entity_key} ${i.field}`.toLowerCase(); return words.filter((w) => k.includes(w)).length; };
  const facts = await listCurrent(a, { type: 'fact' });
  return facts.sort((x, y) => score(y) - score(x)).slice(0, MAX_FACTS);
}
const line = (i: Item & { trust_label: string }) => `- ${i.entity_key} ${i.field}: ${JSON.stringify(i.value)}${i.unit ? ` ${i.unit}` : ''}${i.currency ? ` ${i.currency}` : ''} [${i.trust_label}]`;

// `history` is the earlier turns of this conversation, oldest first.
export async function agentChat(a: Actor, agent: Agent, text: string, w: Writer, history: { role: 'user' | 'agent'; content: string }[] = [], team?: TeamDeps, sessionId?: string, notAJob = false, rulesText?: string): Promise<string> {
  if (agent === 'research' && !notAJob) { // notAJob: the chat layer already asked Jev and it was not a request to go and do work, so it is answered like any other message
    // Only said to have started if it really has: a helper of its own takes the job and works on it while the person does something else.
    if (!team) return 'Research is not connected in this setup, so nothing was started.';
    // From a chat: an ordinary job with this chat as its home, so it shows on the Helpers tab and its result (or why it stopped) is posted HERE (15 Nov 2026: it used to be posted to the strategy workspace, where nobody was looking).
    if (sessionId) {
      await gate(a, 'research');
      await startFromChat(a, team, 'research', text, sessionId);
      return `I have started looking into "${text.slice(0, 120)}". When it ends I will post here what it found, with the sources it really read, or why it stopped.`;
    }
    const job = await startResearch(a, text);
    void inSlot(() => runResearch(a, job, agentResearcher(a, team))).catch(() => undefined);
    return `I have started looking into "${text.slice(0, 120)}". I will post the summary in the main conversation when I am done.`;
  }
  await gate(a, agent);
  // A business started on the My business path gets the guided Admin: it leads the idea-finding or keeps the plan, from the playbook. A business that never chose keeps the ordinary helpers.
  if (agent === 'admin') {
    const stage = await chosenStage(a);
    if (stage) rulesText = `${rulesText ?? rules(agent)}

${stage === 'ideation' ? `${(await ideaMode(a)) === 'surprise' ? SURPRISE_RULES : IDEATION_RULES}

${PLAYBOOK}` : PLAN_RULES}`;
  }
  // With tools on, the helper gets a context pack matched to the request, can look things up, does its sums with a calculator, and every figure is traced.
  // If that path fails (the model is down, or ran out of room) the plain path below still answers.
  if (team?.chatTools) {
    try {
      const got = await answerWithTools(a, { brain: team.brain, st: team.st, start: (who, goal, th, context) => startFromChat(a, team, who as Agent, goal, th, context) }, { rules: rulesText ?? rules(agent), agent, text, history, threadId: sessionId });
      await emit(a, agent, { kind: 'chat_reply', v: { model: 'chat-tools', prompt: 'chatloop-v1' }, content: { message: text, reply: got.text, calls: got.calls, unchecked: got.unsupported }, memoryItemIds: got.refs.filter((r) => r.startsWith('memory_item:')).map((r) => r.slice(12)) });
      await appendAudit(a.dal, { actor: 'agent:' + agent, action: 'chat.answered_with_tools', entity: `profile:${a.profileId}`, after: { calls: got.calls, unchecked: got.unsupported.length, thread: sessionId ?? null } });
      return got.text;
    } catch (e) { if (e instanceof AccountError) throw e; /* fall through to the plain path */ }
  }
  const past = earlier(history);
  const facts = await onRecord(a, agent, text);
  const record = facts.length ? facts.map(line).join('\n') : '(nothing on record for this yet)';
  // Notes written in this client session, and no other session's (memory/memory.ts scope).
  const notes = sessionId ? (await listCurrent(a, { type: 'observation' }, sessionId)).filter((i) => i.thread_id === sessionId) : [];
  let reply: string;
  try { reply = await w.write(`${rulesText ?? rules(agent)}\n${await brief(a, sessionId)}`,`What the business has on record:\n${record}\n${notes.length ? `Notes in this client session:\n${notes.map((i) => `- ${JSON.stringify(i.value)} [${i.trust_label}]`).join('\n')}\n` : ''}${past ? `Earlier:\n${past}\n` : ''}Message: ${text}`); }
  catch { throw new AccountError(`The ${AGENT_NAME[agent]} could not be reached. Nothing was changed. Try again in a moment.`); }
  reply ||= 'I have nothing to add yet.';
  await emit(a, agent, { kind: 'chat_reply', v: { model: w.model, prompt: w.promptVersion }, content: { message: text, reply }, memoryItemIds: [...facts, ...notes].map((i) => i.id) });
  return reply;
}

// An ordinary message that is not a piece of work (a question, a greeting, a thought): answered in a plain voice with no helper's name on it, from the same business memory. No job is started.
const TALK_RULES = 'You are the assistant for a business, talking with a member of its team. Answer questions and chat naturally and briefly. You can only read and draft: you cannot send, change or approve anything. The only facts you may state about this business are the ones listed under "What the business has on record" and, in a client session, under "Notes in this client session". Say how each is labelled. If something asked is not there, say it is not on record. Never guess. If the person wants something done (a quote, research, a message, a workflow), tell them to just say so. Use plain English.';
export const talk = (a: Actor, text: string, w: Writer, history: { role: 'user' | 'agent'; content: string }[], team: TeamDeps | undefined, sessionId?: string) => agentChat(a, 'admin', text, w, history, team, sessionId, true, TALK_RULES);

// A reply to write to a client by email (Phase 2). Unlike a chat answer to a team member, this is the email itself, from the business to the
// client: it states only what is on record or in this client session, and says plainly that the business will check and come back for anything
// that is not. It is a draft with a card; a person reads it before it goes anywhere.
export const replyRules = (client: string) => `You write the body of a short, polite email from a business to its client ${client}. Output only the email, starting with a greeting to ${client} in the tone this team uses (a polite default if you are not told). `
  + 'State only facts listed below under "On record" or "Notes". Never invent a date, price, promise or policy. For anything asked that is not listed, say the business will check and come back to them. No headings, no formatting marks, no commentary about what you do or do not know.';

export async function writeClientReply(a: Actor, w: Writer, client: string, mail: string, sessionId: string): Promise<Checked> {
  await gate(a, 'sales');
  const facts = await onRecord(a, 'sales', mail);
  const notes = (await listCurrent(a, { type: 'observation' }, sessionId)).filter((i) => i.thread_id === sessionId);
  const learned = await lessonsBrief(a);
  const system = `${learned ? `${learned}

` : ''}${replyRules(client)}`;
  const record = facts.length ? facts.map(line).join('\n') : '(nothing)';
  const material = `On record:\n${record}\n${notes.length ? `Notes:\n${notes.map((i) => `- ${JSON.stringify(i.value)}`).join('\n')}\n` : ''}\nTheir email:\n${mail.slice(0, 3000)}`;
  const got = await writeChecked(w, system, material);
  await emit(a, 'sales', { kind: 'chat_reply', v: { model: w.model, prompt: w.promptVersion }, content: { message: mail.slice(0, 500), reply: got.text, issues: got.issues }, memoryItemIds: [...facts, ...notes].map((i) => i.id) });
  return { ...got, text: got.text || `Dear ${client},\n\nThank you for your email. We will check and come back to you.` };
}
