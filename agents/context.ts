import { randomUUID } from 'node:crypto';
import { fence } from '../config/untrusted.ts';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { AUTOCOMPACT_AT, CONTEXT_WINDOW_TOKENS, KEEP_RECENT_MESSAGES } from '../config/asks.ts';
import { NOT_DONE, type Turn, type Writer } from './writer.ts';
import type { ChatMsg } from './llm.ts';

// A working memory for the helpers (founder, 10 Nov 2026), like the context window of a chat with Claude. A chat or a job has a window of
// CONTEXT_WINDOW_TOKENS. Everything said so far is read by the helper until the window is nearly full; then the older part is compacted into a
// summary (automatically at AUTOCOMPACT_AT of the window, or when a person types /compact), and the helper reads the summary plus what came after.
// Nothing is deleted: the original messages stay in the chat and in the database, the summary is a new record, and a person can read it.
// The window is a choice about cost and focus, not the model's own limit.

// ponytail: about 3.6 characters to a token for English; swap in the provider's own count if the margin ever matters.
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.6);

interface Msg { id: string; seq: number | string; role: 'user' | 'agent'; content: string; label: string | null; thread_id: string | null }
interface Summary { id: string; upto_seq: number | string; content: string; tokens_before: number; tokens_after: number; created_at: Date | string }

const seqOf = (m: { seq: number | string }) => Number(m.seq);
export async function latestSummary(a: Actor, threadId: string): Promise<Summary | undefined> {
  return (await a.dal.find<Summary>('chat_summaries', { thread_id: threadId })).sort((x, y) => seqOf({ seq: y.upto_seq }) - seqOf({ seq: x.upto_seq }))[0];
}
const threadMessages = async (a: Actor, threadId: string) => (await a.dal.find<Msg>('chat_messages', { thread_id: threadId })).filter((m) => m.label !== 'state').sort((x, y) => seqOf(x) - seqOf(y));
const SUMMARY_LABEL = 'summary';

// What a helper reads of this chat: the latest summary (if the chat was compacted) and every message after it. The compaction marker itself is not
// a message to read, it is the summary's notice for people.
export async function threadContext(a: Actor, threadId: string): Promise<{ turns: Turn[]; tokens: number; summarised: boolean }> {
  const s = await latestSummary(a, threadId);
  const after = (await threadMessages(a, threadId)).filter((m) => m.label !== SUMMARY_LABEL && (!s || seqOf(m) > seqOf({ seq: s.upto_seq })));
  const turns: Turn[] = [
    ...(s ? [{ role: 'agent' as const, content: `Summary of the earlier part of this chat (written by the platform; the original messages are still stored): ${s.content}` }] : []),
    ...after.map((m) => ({ role: m.role, content: m.role === 'user' ? fence(m.content) : m.content })),
  ];
  return { turns, tokens: turns.reduce((n, t) => n + estimateTokens(t.content) + 4, 0), summarised: !!s };
}

export interface Usage { used: number; limit: number; percent: number; summaries: number }
export async function contextUsage(a: Actor, threadId: string, limit = CONTEXT_WINDOW_TOKENS): Promise<Usage> {
  const { tokens } = await threadContext(a, threadId);
  return { used: tokens, limit, percent: Math.min(100, Math.round((tokens / limit) * 100)), summaries: (await a.dal.find('chat_summaries', { thread_id: threadId })).length };
}

const INSTRUCTIONS = 'You compact a chat so that a helper can carry on without the original messages. Write a summary that keeps: what the person wants and what was decided; '
  + 'names, email addresses, references and other details with their exact values; figures and where each came from (a document, quote or record id if one was given); '
  + 'what was drafted, approved, rejected or left waiting (only as the chat itself says); open questions and the next steps; anything promised to anyone. '
  + 'Add nothing that is not in the chat, and say nothing was done unless the chat shows it. Plain text, short bullets, under 400 words.';

export interface CompactOptions { auto?: boolean; focus?: string; keep?: number; limit?: number }
// Turns the older part of a chat into a summary and keeps the newest messages as they are. Returns nothing when there is nothing old enough to summarise.
export async function compactThread(a: Actor, threadId: string, w: Writer, o: CompactOptions = {}): Promise<{ summary: string; before: number; after: number; messages: number } | null> {
  const s = await latestSummary(a, threadId);
  const live = (await threadMessages(a, threadId)).filter((m) => m.label !== SUMMARY_LABEL && (!s || seqOf(m) > seqOf({ seq: s.upto_seq })));
  const keep = o.keep ?? KEEP_RECENT_MESSAGES;
  const old = live.slice(0, Math.max(0, live.length - keep));
  if (!old.length) return null;
  const before = (await threadContext(a, threadId)).tokens;
  const text = `${s ? `Earlier summary:\n${s.content}\n\n` : ''}Messages to fold in:\n${old.map((m) => `${m.role === 'user' ? 'Person' : 'Helper'}: ${m.role === 'user' ? fence(m.content) : m.content}`).join('\n')}`;
  const instructions = `${INSTRUCTIONS}${o.focus ? ` The person asks you to focus on: ${o.focus.slice(0, 300)}.` : ''}`;
  const summary = (await w.write(instructions, text)).replace(NOT_DONE, '').trim();
  if (!summary) return null;
  const upto = seqOf(old[old.length - 1]);
  await a.dal.insert('chat_summaries', { id: randomUUID(), thread_id: threadId, upto_seq: upto, content: summary, tokens_before: before, tokens_after: 0, auto: !!o.auto, calls: 1 });
  const after = (await threadContext(a, threadId)).tokens;
  await a.dal.update('chat_summaries', { tokens_after: after }, { thread_id: threadId, upto_seq: upto });
  await appendAudit(a.dal, { actor: o.auto ? 'system:context' : a.profileId, action: 'chat.compacted', entity: `chat_thread:${threadId}`, after: { auto: !!o.auto, messages: old.length, tokens_before: before, tokens_after: after, calls: 1 } });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: `${o.auto ? 'This chat was getting long, so' : 'You asked, so'} ${old.length} earlier messages are now a summary (about ${before} tokens down to ${after}). The original messages are still here. Helpers read the summary and what came after.\n\nSummary:\n${summary}`, label: SUMMARY_LABEL, thread_id: threadId, agent: null });
  return { summary, before, after, messages: old.length };
}

// Called before a helper reads the chat. When the chat has grown past AUTOCOMPACT_AT of the window it is compacted first, once.
export async function contextFor(a: Actor, threadId: string, w: Writer, limit = CONTEXT_WINDOW_TOKENS): Promise<Turn[]> {
  let c = await threadContext(a, threadId);
  if (c.tokens > limit * AUTOCOMPACT_AT) {
    try { if (await compactThread(a, threadId, w, { auto: true })) c = await threadContext(a, threadId); }
    catch { /* a failed compaction never stops the helper: it reads what there is, and the next message tries again */ }
  }
  return c.turns;
}

// --- Inside one job (the helpers' tool loop) ------------------------------------------------------------------------------------------------------------
export const jobTokens = (system: string, messages: ChatMsg[]) => estimateTokens(system) + messages.reduce((n, m) => n + estimateTokens(m.content ?? '') + estimateTokens('tool_calls' in m ? JSON.stringify(m.tool_calls ?? '') : '') + 4, 0);

const render = (m: ChatMsg) => m.role === 'tool' ? `Tool result: ${(m.content ?? '').slice(0, 700)}`
  : m.role === 'assistant' ? `Helper: ${(m.content ?? '').slice(0, 700)}${m.tool_calls?.length ? ` [asked for: ${m.tool_calls.map((c) => `${c.function.name}(${c.function.arguments.slice(0, 200)})`).join('; ')}]` : ''}`
  : `Person: ${(m.content ?? '').slice(0, 700)}`;

// Folds the middle of a long job into a summary that rides on the first message. The first message (the goal) and the latest turns are kept as
// they are, and the cut always falls where an assistant turn begins, so a tool result is never separated from the call that asked for it.
export async function compactJob(messages: ChatMsg[], summarise: (instructions: string, text: string) => Promise<string>, keepTurns = 4): Promise<ChatMsg[] | null> {
  let cut = -1;
  for (let k = messages.length - 1, seen = 0; k >= 1; k--) { if (messages[k].role === 'assistant' && ++seen >= keepTurns) { cut = k; break; } }
  if (cut <= 1) return null;
  const text = messages.slice(0, cut).map(render).join('\n');
  const summary = (await summarise('You compact the work so far of a helper on one job, so it can carry on. Keep: the goal, every source reference in square brackets that it has seen (they stay citable), each finding with its exact figures, what it already tried, and what is still to do. Add nothing new. Under 400 words.', text)).trim();
  if (!summary) return null;
  const [goal, ...rest] = [messages[0], ...messages.slice(cut)];
  return [{ ...goal, content: `${goal.content ?? ''}\n\nYour work so far on this job, compacted (the sources it names are still citable):\n${summary}` }, ...rest];
}
