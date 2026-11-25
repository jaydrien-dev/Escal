import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { agentChat } from '../agents/chat.ts';
import { answerWithTools } from '../agents/chatloop.ts';
import { calculate } from '../agents/chattools.ts';
import { buildPack } from '../agents/contextpack.ts';
import type { Brain, ModelTurn } from '../agents/llm.ts';
import { queryTerms, retrieve } from '../agents/retrieval.ts';
import type { TeamDeps } from '../agents/team.ts';
import { createClient } from '../chat/clients.ts';
import type { Jev } from '../decisions/jev.ts';
import { chunkLines, indexDocument, indexSome } from '../ingestion/chunks.ts';
import { archiveDocument, addItem, approveItem, uploadDocument } from '../memory/memory.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// These tests cover the privacy layer, which is OFF by default (founder, 15 Nov 2026); they run with it switched on (PRIVACY_RULES=1).
beforeAll(() => { process.env.PRIVACY_RULES = '1'; }); afterAll(() => { delete process.env.PRIVACY_RULES; });

// Helpers answer with the right context and with tools: a context pack matched to the request, ranked search over everything the business has (facts,
// prices and the text of stored documents), a calculator for every sum, and every figure in an answer traced to a record, the chat or a calculation.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }; } } });

test('the calculator does arithmetic and nothing else', () => {
  expect(calculate('500*11.2')).toBe(5600);
  expect(calculate('(4.7-4)/4*100')).toBeCloseTo(17.5, 6);
  expect(calculate('12%')).toBe(0.12);
  expect(calculate('100*(1+12%)')).toBeCloseTo(112, 6);
  expect(calculate('1,200 x 3')).toBe(3600);
  expect(calculate('round(3.14159,2)')).toBe(3.14);
  expect(calculate('max(2,9,4)+min(5,3)+sum(1,2,3)')).toBe(9 + 3 + 6);
  expect(calculate('2^3^2')).toBe(512); // right to left, like the maths it follows
  expect(calculate('-(2+3)*4')).toBe(-20);
  for (const bad of ['process.exit()', 'require("fs")', '2**3', '1/0', '(1+2', '', 'a+b', 'sqrt(-4)', '1;2', 'x'.repeat(300)]) expect(() => calculate(bad), bad).toThrow();
});

test('a request becomes search terms: stop words go, codes with a dash come first, and nothing in them can be read as search syntax', () => {
  expect(queryTerms('Please tell me what the lead time is for WIDGET-A from Supplier Alpha')).toEqual(['widget-a', 'supplier', 'alpha', 'lead', 'time']);
  expect(queryTerms("a'); DROP TABLE x; --")).not.toContain("'");
  expect(queryTerms('')).toEqual([]);
});

test('a stored document is cut into passages that keep their line numbers, once, and older documents are indexed when a search needs them', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1} ${'word '.repeat(12)}`);
  const chunks = chunkLines(lines);
  expect(chunks.length).toBeGreaterThan(3);
  expect(chunks[0].first).toBe(1);
  expect(chunks.map((c) => c.body.split('\n').length).reduce((n, x) => n + x, 0)).toBe(60);
  const db = await appDb(); const { actor: a } = await org(db); const st = storage();
  const up = await uploadDocument(a, st, jev, { filename: 'terms.txt', bytes: Buffer.from('Terms of supply\nPayment within thirty days of delivery.\nLate delivery attracts a two percent credit.\nGoods remain ours until paid.') });
  expect((await a.dal.find('document_chunks', { document_id: up.documentId })).length).toBe(1);
  expect(await indexDocument(a, st, { id: up.documentId, type: 'text', file_path: (await a.dal.find<{ file_path: string }>('source_documents', { id: up.documentId }))[0].file_path })).toBe(0); // already indexed: nothing added
  // a document stored before indexing existed: a row and a file, no pieces
  const id = randomUUID(), rel = `${a.dal.tenantId}/old-${id}.txt`;
  const { mkdir } = await import('node:fs/promises'); await mkdir(join(st.root, a.dal.tenantId), { recursive: true });
  writeFileSync(join(st.root, rel), 'Warranty covers manufacturing faults for twelve months.\nSecond line about returns.');
  await a.dal.insert('source_documents', { id, type: 'text', filename: 'old-warranty.txt', file_path: rel, content_hash: `h-${id}`, processing: 'stored' });
  expect((await a.dal.unindexedDocuments()).map((d) => d.id)).toContain(id);
  expect(await indexSome(a, st)).toBeGreaterThan(0);
  expect((await a.dal.unindexedDocuments()).map((d) => d.id)).not.toContain(id);
});

async function seeded() {
  const db = await appDb(); const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee'); const employee = await authenticate(db, emp.token);
  const st = storage();
  const f = await addItem(admin, jev, { type: 'fact', entityKey: 'supplier-alpha', field: 'lead time for WIDGET-A', value: '14 working days', sourceReference: 'source_document:t#1' });
  await approveItem(admin, f.inboxId!);
  const secret = await uploadDocument(admin, st, jev, { filename: 'rebate-agreement.txt', bytes: Buffer.from('Confidential rebate agreement with supplier alpha: nine percent back on every order.'), restricted: true });
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Alpha', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4.2, currency: 'USD', unit: 'unit', source_reference: 'source_document:t#3' });
  const doc = await uploadDocument(admin, st, jev, { filename: 'supply-terms.txt', bytes: Buffer.from('Supply terms with Alpha\nReturns are accepted within thirty days if the goods are unused.\nA restocking fee of five percent applies to returned goods.\nFreight is paid by the buyer.') });
  return { db, admin, employee, st, doc, fact: f.id, secret: secret.documentId };
}

test('retrieval ranks facts, prices and passages of documents, with a ref on each, and never returns what the person may not see', async () => {
  const s = await seeded();
  const hits = await retrieve(s.admin, s.st, 'What is the lead time for WIDGET-A and what is the returns policy?');
  expect(hits.map((h) => h.kind).sort()).toEqual(['passage', 'price', 'record']);
  expect(hits.find((h) => h.kind === 'record')!.ref).toBe(`memory_item:${s.fact}`);
  expect(hits.find((h) => h.kind === 'price')!.text).toContain('WIDGET-A: 4.2 USD per unit');
  const passage = hits.find((h) => h.kind === 'passage')!;
  expect(passage.ref).toMatch(new RegExp(`^source_document:${s.doc.documentId}#lines?-?`));
  expect(passage.text).toContain('restocking fee');
  // a restricted fact is not shown to an employee who did not add it; the admin sees it
  const asked = (who: typeof s.admin) => retrieve(who, s.st, 'confidential rebate agreement supplier alpha');
  expect((await asked(s.admin)).some((h) => h.kind === 'passage' && h.text.includes('nine percent'))).toBe(true);
  expect((await asked(s.employee)).some((h) => h.kind === 'passage' && h.text.includes('nine percent'))).toBe(false); // restricted: not for this person
  // an archived document is not searched
  await archiveDocument(s.admin, s.doc.documentId, 'old');
  expect((await retrieve(s.admin, s.st, 'restocking fee returned goods')).some((h) => h.kind === 'passage')).toBe(false);
  // another organisation's data is never found
  const other = await org(s.db, 'other@x.test');
  expect(await retrieve(other.actor, s.st, 'WIDGET-A lead time supply terms')).toEqual([]);
});

test('the context pack opens with the client\'s history in a client session, then what matches, inside a budget, every line with its ref', async () => {
  const s = await seeded();
  const c = await createClient(s.employee, 'Acme', { email: 'mei@acme.test' });
  const q = randomUUID();
  await s.admin.dal.insert('quotes', { id: q, client_id: (await s.admin.dal.find<{ client_id: string }>('chat_threads', { id: c.threadId }))[0].client_id, items: [{ item: 'WIDGET-A', quantity: 500, sell: 4.7, currency: 'USD' }], margin: 0.12 });
  await s.admin.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: 'Minutes of Order call (from the transcript call.vtt)\n\nAcme confirmed 500 WIDGET-A.\n\nDecisions\n- Order confirmed', thread_id: c.threadId, agent: 'secretary' });
  const pack = await buildPack(s.employee, s.st, { agent: 'sales', text: 'what is the lead time for WIDGET-A for this client?', threadId: c.threadId });
  expect(pack.text).toContain('Client: Acme, contact mei@acme.test');
  expect(pack.text).toContain('500 x WIDGET-A at 4.7 USD');
  expect(pack.text).toContain('Latest meeting minutes: Minutes of Order call');
  expect(pack.text).toContain('lead time for WIDGET-A: 14 working days');
  expect(pack.refs).toEqual(expect.arrayContaining([`memory_item:${s.fact}`, `quote:${q}`]));
  expect(pack.text.indexOf('This client')).toBeLessThan(pack.text.indexOf('Records and prices'));
  const tiny = await buildPack(s.employee, s.st, { agent: 'sales', text: 'lead time WIDGET-A', threadId: c.threadId, budget: 40 });
  expect(tiny.tokens).toBeLessThanOrEqual(40);
  expect((await buildPack(s.employee, s.st, { agent: 'sales', text: 'zzzzqqqq unmatched words' })).text).toBe('Nothing on record matched this request.');
});

// --- the loop -----------------------------------------------------------------------------------------------------------------------------------------------
const call = (name: string, args: object, id = `c-${Math.random().toString(36).slice(2, 7)}`): ModelTurn => ({ content: '', toolCalls: [{ id, name, args: args as Record<string, unknown> }] });
const scripted = (turns: (ModelTurn | ((req: Parameters<Brain>[0]) => ModelTurn))[], log: Parameters<Brain>[0][] = []): Brain => {
  let i = 0;
  return async (req) => { log.push({ ...req, messages: structuredClone(req.messages) }); const t = turns[Math.min(i++, turns.length - 1)]; return typeof t === 'function' ? t(req) : t; };
};
const RULES = 'You are the Sales agent.';

test('the helper answers from the pack, looks up what is missing, does its sum with the calculator, and cites; a traced answer carries no warning', async () => {
  const s = await seeded();
  const log: Parameters<Brain>[0][] = [];
  const brain = scripted([
    call('search_records', { query: 'returns policy' }),
    call('calculate', { expression: '500*4.2' }),
    { content: `Lead time for WIDGET-A is 14 working days [memory_item:${s.fact}]. Returns are accepted within thirty days. 500 units at 4.2 USD cost 2100 USD (500*4.2 = 2100).`, toolCalls: [] },
  ], log);
  const r = await answerWithTools(s.admin, { brain, st: s.st }, { rules: RULES, agent: 'sales', text: 'Lead time for WIDGET-A, the returns policy, and what do 500 units cost?', history: [] });
  expect(r.calls).toBe(3);
  expect(r.unsupported).toEqual([]);
  expect(r.text).not.toContain('Check:');
  expect(log[0].tools.map((t) => t.name).sort()).toEqual(['ask_owner_computer', 'calculate', 'client_history', 'decide_requirement', 'find_free_slots', 'finish_deadline', 'flag_against_requirement', 'list_artifacts', 'list_deadlines', 'list_errands', 'list_money', 'list_quotes', 'list_requirements', 'make_diagram', 'make_document', 'mark_errand_step', 'open_actions', 'propose_direction_change', 'read_artifact', 'read_business_plan', 'read_document', 'read_payments', 'record_cost', 'record_post_result', 'save_deadline', 'save_errand', 'save_marketing_doc', 'save_post_draft', 'save_requirement', 'search_records', 'start_research', 'start_surprise', 'update_business_plan']);
  expect(String(log[0].messages[0].content)).toContain('Context pack for this request'); // the pack is there before any tool is asked
  expect(String(log[0].messages[0].content)).toContain('lead time for WIDGET-A: 14 working days');
  expect(log[2].messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n')).toContain('500*4.2 = 2100');
  expect(r.refs).toContain(`memory_item:${s.fact}`);
});

test('a figure that is in no record, no tool result, no message and no calculation is named in a plain note under the answer', async () => {
  const s = await seeded();
  const brain = scripted([{ content: 'The lead time is 14 working days, and we usually give a 7% discount over 1000 units.', toolCalls: [] }]);
  const r = await answerWithTools(s.admin, { brain, st: s.st }, { rules: RULES, agent: 'sales', text: 'lead time for WIDGET-A?', history: [] });
  expect(r.unsupported).toEqual(['7', '1000']);
  expect(r.text).toContain('Check: the figures 7, 1000 are not in the records, the chat or a calculation I made here, so treat them as unchecked.');
  expect(r.text.startsWith('The lead time is 14 working days')).toBe(true); // the answer itself is untouched
  // a number from the person's own words, or from the chat so far, is theirs and is fine
  const own = await answerWithTools(s.admin, { brain: scripted([{ content: 'For 800 units I would check the price list first.', toolCalls: [] }]), st: s.st }, { rules: RULES, agent: 'sales', text: 'Quote 800 units', history: [] });
  expect(own.unsupported).toEqual([]);
});

test('a tool that fails, an unknown tool and bad arguments are told back to the model, and a loop that never settles is ended with an honest line', async () => {
  const s = await seeded();
  const log: Parameters<Brain>[0][] = [];
  const brain = scripted([
    call('calculate', { expression: 'process.exit()' }, 'a'),
    call('delete_everything', {}, 'b'),
    { content: '', toolCalls: [{ id: 'c', name: 'search_records', args: {}, bad: true }] },
    call('search_records', { query: 'x' }, 'd'),
    call('search_records', { query: 'y' }, 'e'),
    { content: '', toolCalls: [] }, // the last turn: no tools offered, and it says nothing
  ], log);
  const r = await answerWithTools(s.admin, { brain, st: s.st }, { rules: RULES, agent: 'sales', text: 'help', history: [] });
  const told = log.flatMap((l) => l.messages).filter((m) => m.role === 'tool').map((m) => String(m.content));
  expect(told.some((m) => m.startsWith('Error: That is not an expression'))).toBe(true);
  expect(told.some((m) => m.includes('not available to you'))).toBe(true);
  expect(told.some((m) => m.includes('not valid JSON'))).toBe(true);
  expect(r.text).toContain('I could not finish this from what I could find');
  expect(log.at(-1)!.tools).toEqual([]); // the last turn offers no tools, so it must answer
});

test('agentChat uses the loop when tools are on, records it, and falls back to the plain writer when the model fails; off, nothing changes', async () => {
  const s = await seeded();
  const writer = { model: 'm', promptVersion: 'p', async write() { return 'plain reply from the writer'; } };
  const brain = scripted([{ content: `It is 14 working days [memory_item:${s.fact}].`, toolCalls: [] }]);
  const on: TeamDeps = { brain, st: s.st, jev, chatTools: true };
  const out = await agentChat(s.admin, 'sales', 'lead time for WIDGET-A?', writer, [], on);
  expect(out).toContain('14 working days');
  expect((await s.admin.dal.find('audit_log', { action: 'chat.answered_with_tools' }))).toHaveLength(1);
  const broken: Brain = async () => { throw new Error('down'); };
  expect(await agentChat(s.admin, 'sales', 'lead time for WIDGET-A?', writer, [], { brain: broken, st: s.st, jev, chatTools: true })).toBe('plain reply from the writer');
  expect(await agentChat(s.admin, 'sales', 'lead time for WIDGET-A?', writer, [], { brain, st: s.st, jev })).toBe('plain reply from the writer'); // tools off
});
