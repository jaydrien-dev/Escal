import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { compactJob, compactThread, contextFor, contextUsage, estimateTokens, jobTokens, latestSummary, threadContext } from '../agents/context.ts';
import type { Brain, ChatMsg } from '../agents/llm.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import type { Writer } from '../agents/writer.ts';
import { messages, newThread, send, type ChatDeps } from '../chat/chat.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { usageToday } from '../workflows/usage.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplinedBrain, org } from './helpers.ts';

// The helpers have a working memory like a context window: a chat or a job holds up to a limit, then the older part is compacted into a summary,
// by itself or when a person types /compact. Nothing is deleted, and the summary is a record anyone can read.
const writer = (log: { instructions: string; input: string }[] = [], fail = false): Writer => ({ model: 'm', promptVersion: 'p', async write(instructions, input) {
  log.push({ instructions, input }); if (fail) throw new Error('down');
  return /Messages to fold in/.test(input) ? `SUMMARY: the person wants 500 widgets for Acme, email buyer@acme.test, quote Q-1 at 12 USD.` : 'Here is what I see.';
} });
async function setup() {
  const db = await appDb(); const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee'); const employee = await authenticate(db, emp.token);
  const threadId = await newThread(employee, { title: 'long chat', agent: null });
  const say = async (n: number) => { for (let i = 0; i < n; i++) await admin.dal.insert('chat_messages', { id: randomUUID(), role: i % 2 ? 'agent' : 'user', author: null, content: `message ${i} ${'detail '.repeat(20)}`, thread_id: threadId, agent: i % 2 ? 'sales' : null }); };
  return { db, admin, employee, threadId, say };
}

test('tokens are estimated from length, and a short chat is read whole', async () => {
  expect(estimateTokens('x'.repeat(360))).toBe(100);
  const s = await setup(); await s.say(4);
  const c = await threadContext(s.admin, s.threadId);
  expect(c.turns).toHaveLength(4);
  expect(c.summarised).toBe(false);
  expect(await contextUsage(s.admin, s.threadId, 1000)).toMatchObject({ summaries: 0, limit: 1000 });
});

test('compacting folds the older messages into a summary and keeps the newest as they are; nothing is deleted', async () => {
  const s = await setup(); await s.say(14);
  const log: { instructions: string; input: string }[] = [];
  const r = (await compactThread(s.admin, s.threadId, writer(log), { focus: 'the quote' }))!;
  expect(r.messages).toBe(8); // 14 messages, the newest 6 kept
  expect(r.summary).toContain('SUMMARY');
  expect(log[0].instructions).toContain('focus on: the quote');
  expect(log[0].input).toContain('message 0');
  expect(log[0].input).not.toContain('message 13'); // the newest are not folded in
  const c = await threadContext(s.admin, s.threadId);
  expect(c.summarised).toBe(true);
  expect(c.turns).toHaveLength(7); // the summary and the 6 newest
  expect(c.turns[0].content).toContain('Summary of the earlier part of this chat');
  expect(c.turns.at(-1)!.content).toContain('message 13');
  expect(c.tokens).toBeLessThan(r.before);
  // every original message is still stored, and the notice for people is a message of its own that helpers do not re-read
  const all = await messages(s.admin, s.threadId);
  expect(all.filter((m) => m.label !== 'summary')).toHaveLength(14);
  expect(all.filter((m) => m.label === 'summary')).toHaveLength(1);
  expect(all.at(-1)!.content).toContain('You asked, so 8 earlier messages are now a summary');
  expect((await latestSummary(s.admin, s.threadId))!.content).toBe(r.summary);
  expect((await s.admin.dal.find('audit_log', { action: 'chat.compacted' }))).toHaveLength(1);
  // a second compaction folds the first summary in and moves on
  await s.say(10);
  const log2: { instructions: string; input: string }[] = [];
  await compactThread(s.admin, s.threadId, writer(log2));
  expect(log2[0].input).toContain('Earlier summary:');
  expect((await threadContext(s.admin, s.threadId)).turns.filter((t) => t.content.startsWith('Summary of the earlier'))).toHaveLength(1);
  expect(await s.admin.dal.find('chat_summaries', { thread_id: s.threadId })).toHaveLength(2);
});

test('a short chat has nothing to compact', async () => {
  const s = await setup(); await s.say(5);
  expect(await compactThread(s.admin, s.threadId, writer())).toBeNull();
});

test('a chat past 80% of the window compacts itself once before a helper reads it; below that nothing happens; a failing compaction never stops the helper', async () => {
  const s = await setup(); await s.say(20);
  const full = (await threadContext(s.admin, s.threadId)).tokens;
  const log: { instructions: string; input: string }[] = [];
  expect((await contextFor(s.admin, s.threadId, writer(log), full * 2)).length).toBe(20); // plenty of room
  expect(log).toHaveLength(0);
  const down = await contextFor(s.admin, s.threadId, writer([], true), Math.floor(full / 0.8) - 50);
  expect(down.length).toBe(20); // compaction failed: it reads what there is
  expect(await s.admin.dal.find('chat_summaries', { thread_id: s.threadId })).toHaveLength(0);
  const turns = await contextFor(s.admin, s.threadId, writer(log), Math.floor(full / 0.8) - 50);
  expect(turns[0].content).toContain('Summary of the earlier part');
  expect(turns.length).toBe(7);
  expect((await s.admin.dal.find<{ after: { auto: boolean } }>('audit_log', { action: 'chat.compacted' }))[0].after.auto).toBe(true);
  expect((await usageToday(s.admin.dal)).calls).toBe(1); // compaction is a model call and counts toward the daily ceiling
});

const jevRoute: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const k = Object.keys((qs.q as { criteria: object }).criteria); return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: k.includes('sales') ? 'sales' : k.includes('client') ? 'other' : k.includes('quote_many') ? 'other' : k[0], confidence: 0.95 } } }; } } });

test('/compact in the chat compacts it, on request and with a focus, and a helper then reads the summary plus what came after', async () => {
  const s = await setup(); await s.say(14);
  const log: { instructions: string; input: string }[] = [];
  const w = writer(log);
  const deps = { jev: jevRoute, writer: w, drafter: undefined as never } as ChatDeps;
  const r = await send(s.employee, deps, '/compact the quote', s.threadId);
  expect(r).toMatchObject({ status: 'handled', routedBy: 'person' });
  expect(log[0].instructions).toContain('focus on: the quote');
  expect((await messages(s.employee, s.threadId)).at(-1)!.label).toBe('summary');
  // asking a helper something now reads the summary, not the 8 old messages
  await send(s.employee, deps, 'what did we decide about the quote?', s.threadId);
  const read = log.at(-1)!.input;
  expect(read).toContain('Summary of the earlier part of this chat');
  expect(read).toContain('quote Q-1 at 12 USD');
  expect(read).not.toContain('message 0 ');
  // nothing to compact yet in a fresh chat
  const fresh = await newThread(s.employee, { title: 'new', agent: null });
  await send(s.employee, deps, '/compact', fresh);
  expect((await messages(s.employee, fresh)).at(-1)!.content).toContain('Nothing to compact yet');
});

test('inside a long job the middle is folded into a summary, the goal and the latest turns stay, and a source seen early is still citable', async () => {
  const db = await appDb(); const { actor: admin } = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }; } } });
  const r = await addItem(admin, jev, { type: 'fact', entityKey: 'supplier-a', field: 'lead time', value: '14 days', sourceReference: 'source_document:t#1' });
  await approveItem(admin, r.inboxId!);
  const seenLog: { n: number; tools: number; first: string }[] = [];
  let turn = 0;
  const brain: Brain = async (req) => {
    seenLog.push({ n: req.messages.length, tools: req.tools.length, first: String(req.messages[0].content) });
    if (!req.tools.length) return { content: `JOB SUMMARY: found [memory_item:${r.id}] lead time 14 days.`, toolCalls: [] }; // the compaction call
    turn++;
    const big = 'working '.repeat(120);
    if (turn < 6) return { content: big, toolCalls: [{ id: `c${turn}`, name: 'search_memory', args: { query: 'supplier lead time' } }] };
    return { content: '', toolCalls: [{ id: 'cr', name: 'report', args: { summary: 'Supplier A: 14 days.', evidence: [{ ref: `memory_item:${r.id}`, note: 'the lead time' }] } }] };
  };
  const deps: TeamDeps = { brain: disciplinedBrain(brain), st: storage(), jev, contextWindow: 700 };
  const id = await startTask(admin, 'research', 'Find the lead time for supplier A');
  const t = await runTask(admin, deps, id);
  expect(t.status).toBe('done');
  expect(t.result!.evidence[0].ref).toBe(`memory_item:${r.id}`); // seen in turn 1, cited after the fold
  const compactCall = seenLog.findIndex((x) => x.tools === 0);
  expect(compactCall).toBeGreaterThan(0);
  const after = seenLog[compactCall + 1];
  expect(after.first).toContain('Find the lead time for supplier A'); // the goal stays
  expect(after.first).toContain('JOB SUMMARY');
  expect(after.n).toBeLessThan(seenLog[compactCall - 1].n + 2);
  expect(t.model_calls).toBeGreaterThanOrEqual(7); // the compaction call counts
  expect((await admin.dal.find('audit_log', { action: 'agent_task.compacted' })).length).toBeGreaterThan(0);
});

test('a job is cut only where an assistant turn begins, so a tool result is never parted from its call', async () => {
  const msgs: ChatMsg[] = [{ role: 'user', content: 'goal' }];
  for (let i = 1; i <= 6; i++) { msgs.push({ role: 'assistant', content: `a${i}`, tool_calls: [{ id: `t${i}`, type: 'function', function: { name: 'x', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `t${i}`, content: `r${i}` }); }
  const out = (await compactJob(msgs, async () => 'S', 4))!;
  expect(out[0].content).toContain('S');
  expect(out[1].role).toBe('assistant'); // the first kept message starts a turn
  expect(out.length).toBe(1 + 4 * 2);
  expect(await compactJob(msgs.slice(0, 5), async () => 'S', 4)).toBeNull(); // too short to cut
  expect(jobTokens('system', msgs)).toBeGreaterThan(0);
});
