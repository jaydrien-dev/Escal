import { AccountError, type Actor } from '../accounts/accounts.ts';
import { AGENT_NAME, emit, gate, type Agent } from './core.ts';
import { startResearch } from './research.ts';
import type { Writer } from './writer.ts';

// Chat for the departmental agents (ops, sales, admin, customer service, marketing) and research.
// The strategy agent and the builder have their own chat code. Chat reads and drafts only: this file
// imports no connector and no sender, and every change still has to go through an approval card.

const FOCUS: Partial<Record<Agent, string>> = {
  ops: 'orders and order confirmations',
  sales: 'enquiries and quotes',
  admin: 'documents, deadlines and filing',
  customer_service: 'incoming client messages and replies',
  marketing: 'briefs and content drafts',
};
const rules = (agent: Agent) => `You are the ${AGENT_NAME[agent]} for a business, helping with ${FOCUS[agent] ?? 'its area'}. You can only read and draft: you cannot send, change or approve anything, `
  + 'and anything that goes out or changes a record needs a person to approve it. You cannot see this business\'s records in this conversation, so do not state facts about its orders, prices, clients or documents. '
  + 'Say what you can do, ask for what you need, or suggest which document to add. Use plain English.';

// `history` is the earlier turns of this conversation, oldest first.
export async function agentChat(a: Actor, agent: Agent, text: string, w: Writer, history: { role: 'user' | 'agent'; content: string }[] = []): Promise<string> {
  if (agent === 'research') {
    await startResearch(a, text);
    return `I have started looking into "${text.slice(0, 120)}". I will post the summary in the main conversation when I am done.`;
  }
  await gate(a, agent);
  const past = history.slice(-6).map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.content}`).join('\n');
  let reply: string;
  try { reply = await w.write(rules(agent), `${past ? `Earlier:\n${past}\n` : ''}Message: ${text}`); }
  catch { throw new AccountError(`The ${AGENT_NAME[agent]} could not be reached. Nothing was changed. Try again in a moment.`); }
  reply ||= 'I have nothing to add yet.';
  await emit(a, agent, { kind: 'chat_reply', v: { model: w.model, prompt: w.promptVersion }, content: { message: text, reply } });
  return reply;
}
