import { AccountError, type Actor } from '../accounts/accounts.ts';
import { listCurrent, type Item } from '../memory/memory.ts';
import { brief } from './brief.ts';
import { lessonsBrief } from './lessons.ts';
import { answerWithTools } from './chatloop.ts';
import { appendAudit } from '../audit/audit.ts';
import { writeChecked, type Checked } from './checks.ts';
import { AGENT_NAME, emit, gate, type Agent } from './core.ts';
import { runResearch, startResearch } from './research.ts';
import { agentResearcher, inSlot, type TeamDeps } from './team.ts';
import { earlier, type Writer } from './writer.ts';

// Chat for the helpers (builder's day-to-day work, sales and service, admin, marketing) and research.
// Planning (the Admin helper's workspace) and the builder have their own chat code. Chat reads and drafts only: this file
// imports no connector and no sender, and every change still has to go through an approval card.

const FOCUS: Partial<Record<Agent, string>> = {
  builder: 'building and running workflows, and the day-to-day work: orders, order confirmations and order status',
  sales: 'enquiries, quotes, incoming client messages, replies and deliveries',
  admin: 'documents, deadlines, filing, questions from the team about how things work here, and planning the business',
  secretary: 'meetings, minutes, action items, follow-ups, finding a time and what is on today',
  marketing: 'briefs and content drafts',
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
export async function agentChat(a: Actor, agent: Agent, text: string, w: Writer, history: { role: 'user' | 'agent'; content: string }[] = [], team?: TeamDeps, sessionId?: string): Promise<string> {
  if (agent === 'research') {
    // Only said to have started if it really has: a helper of its own takes the job and works on it while the person does something else.
    if (!team) return 'Research is not connected in this setup, so nothing was started.';
    const job = await startResearch(a, text);
    void inSlot(() => runResearch(a, job, agentResearcher(a, team))).catch(() => undefined);
    return `I have started looking into "${text.slice(0, 120)}". I will post the summary in the main conversation when I am done.`;
  }
  await gate(a, agent);
  // With tools on, the helper gets a context pack matched to the request, can look things up, does its sums with a calculator, and every figure is traced.
  // If that path fails (the model is down, or ran out of room) the plain path below still answers.
  if (team?.chatTools) {
    try {
      const got = await answerWithTools(a, { brain: team.brain, st: team.st }, { rules: rules(agent), agent, text, history, threadId: sessionId });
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
  try { reply = await w.write(`${rules(agent)}\n${await brief(a, sessionId)}`,`What the business has on record:\n${record}\n${notes.length ? `Notes in this client session:\n${notes.map((i) => `- ${JSON.stringify(i.value)} [${i.trust_label}]`).join('\n')}\n` : ''}${past ? `Earlier:\n${past}\n` : ''}Message: ${text}`); }
  catch { throw new AccountError(`The ${AGENT_NAME[agent]} could not be reached. Nothing was changed. Try again in a moment.`); }
  reply ||= 'I have nothing to add yet.';
  await emit(a, agent, { kind: 'chat_reply', v: { model: w.model, prompt: w.promptVersion }, content: { message: text, reply }, memoryItemIds: [...facts, ...notes].map((i) => i.id) });
  return reply;
}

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
