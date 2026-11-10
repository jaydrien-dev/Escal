import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createWorkflow, type ApprovalRow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { classifyRisk, decide, jevRouter, scoreExtraction, JEV_CONFIG, type Jev, type JevClient, type JevQuestion } from '../decisions/jev.ts';
import type { Extraction } from '../extraction/extract.ts';
import { receive } from '../ingestion/pipeline.ts';
import { fixture, fixtureAssist, storage } from './fixtures.ts';
import { appDb, org } from './helpers.ts';

// Stands in for Jev: answers by simple rules over the state, and records every call.
function stub(rule: (state: Record<string, unknown>, q: JevQuestion) => Record<string, unknown>) {
  const calls: { state: Record<string, unknown>; q: JevQuestion }[] = [];
  const client: JevClient = {
    async call(state, { q }) { calls.push({ state: state as Record<string, unknown>, q }); return { model: 'jev-test-1', answers: { q: rule(state as Record<string, unknown>, q) } }; },
  };
  return { calls, jev: { client, threshold: 0.8 } as Jev };
}
const choice = (c: string, confidence = 0.95) => ({ type: 'choice', choice: c, confidence, probabilities: { [c]: confidence } });
const byFile: Record<string, string> = { 'order-confirmation.eml': 'order_confirmation', 'pasted.txt': 'document', 'prices.xlsx': 'document', 'amendment.eml': 'enquiry' };
const router = () => stub((s) => choice(byFile[s.filename as string] ?? 'other'));
const down: Jev = { threshold: 0.8, client: { call: async () => { throw new Error('connect ETIMEDOUT'); } } };

async function setup() {
  const db = await appDb();
  const o = await org(db);
  return { db, a: o.actor, st: storage(), assist: fixtureAssist(o.actor) };
}
const actions = async (a: Awaited<ReturnType<typeof setup>>['a']) => (await listAudit(a.dal)).map((e) => e.action);

test('routing works on synthetic fixtures and stores a prediction with an empty human label', async () => {
  const { a, st, assist } = await setup();
  const { jev, calls } = router();
  for (const [file, label] of Object.entries(byFile)) {
    const r = await receive(a, st, assist, jevRouter(a, st, jev), { filename: file, bytes: fixture(file) });
    expect(r.route).toEqual({ routed: true, label, confidence: 0.95 });
  }
  expect(calls).toHaveLength(4);
  const preds = await a.dal.find<{ kind: string; human_label: string | null; model: string }>('jev_predictions');
  expect(preds).toHaveLength(4);
  expect(preds.every((p) => p.kind === 'routing' && p.human_label === null && p.model === 'jev-test-1')).toBe(true);
});

test('the routing state holds only type, file name, attachment count and a text excerpt', async () => {
  const { a, st, assist } = await setup();
  const { jev, calls } = router();
  await receive(a, st, assist, jevRouter(a, st, jev), { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
  expect(Object.keys(calls[0].state).sort()).toEqual(['attachments', 'document_type', 'filename', 'text']);
  expect((calls[0].state.text as string).length).toBeLessThanOrEqual(1500);
});

test('a builder workflow can add its own routing label', async () => {
  const { a, st, assist } = await setup();
  const { jev, calls } = stub(() => choice('refund_request'));
  const r = await receive(a, st, assist, jevRouter(a, st, jev, { refund_request: 'A client asks for money back' }), { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(r.route).toMatchObject({ routed: true, label: 'refund_request' });
  expect(Object.keys((calls[0].q as { criteria: object }).criteria)).toContain('refund_request');
});

test('a Jev outage stops the item and sends it to a person; nothing else decides', async () => {
  const { a, st, assist } = await setup();
  const r = await receive(a, st, assist, jevRouter(a, st, down), { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(r.route).toEqual({ routed: false, reason: 'Jev is unavailable (connect ETIMEDOUT), so a person decides.' });
  expect(await actions(a)).toEqual(expect.arrayContaining(['jev.unavailable', 'document.needs_human']));
  expect(await a.dal.find('jev_predictions')).toHaveLength(0);
});

test('a malformed Jev answer is treated as an outage', async () => {
  const { a } = await setup();
  for (const bad of [{ type: 'choice', choice: 'nonsense', confidence: 0.9 }, { type: 'choice', choice: 'other' }, { type: 'choice', choice: 'other', confidence: 7 }]) {
    const { jev } = stub(() => bad);
    const d = await decide(a, jev, 'routing', { type: 'choice', instructions: 'x', criteria: { other: 'o' } }, {});
    expect(d).toMatchObject({ ok: false, unavailable: true });
  }
});

test('every Jev call is in the audit log with question, state, answer, confidence and versions', async () => {
  const { a, st, assist } = await setup();
  const { jev } = router();
  await receive(a, st, assist, jevRouter(a, st, jev), { filename: 'amendment.eml', bytes: fixture('amendment.eml') });
  await classifyRisk(a, stub(() => choice('money')).jev, { type: 'fact', field: 'price', value: 4.2, currency: 'USD' });
  await decide(a, down, 'routing', { type: 'choice', instructions: 'x', criteria: { other: 'o' } }, { n: 1 });
  const jevEvents = ((await listAudit(a.dal)) as unknown as { action: string; after: Record<string, unknown> }[]).filter((e) => e.action.startsWith('jev.'));
  expect(jevEvents.map((e) => e.action)).toEqual(['jev.decision', 'jev.decision', 'jev.unavailable']);
  const first = jevEvents[0] as unknown as { after: Record<string, unknown>; model_version: string };
  expect(first.after).toMatchObject({ question: expect.any(String), state: expect.any(Object), answer: expect.any(Object), confidence: 0.95, label: 'enquiry' });
  expect(first.model_version).toContain('jev-test-1');
  expect(first.model_version).toContain('rest/v1/systemone');
  expect(jevEvents[2].after).toMatchObject({ state: { n: 1 }, reason: expect.stringContaining('unavailable') });
});

test('low confidence goes to a person with the reason, and is still recorded', async () => {
  const { a, st, assist } = await setup();
  const { jev } = stub(() => choice('enquiry', 0.5));
  const r = await receive(a, st, assist, jevRouter(a, st, jev), { filename: 'amendment.eml', bytes: fixture('amendment.eml') });
  expect(r.route).toEqual({ routed: false, reason: 'Jev was not sure enough (0.50 for "enquiry", needs 0.8), so a person decides.' });
  expect(await a.dal.find('jev_predictions')).toHaveLength(1);
  expect(await actions(a)).toContain('jev.low_confidence');
});

test('the confidence threshold is in config (0.70, founder); if it is ever unset nothing is decided and Jev is not called', async () => {
  expect(JEV_CONFIG.confidenceThreshold).toBe(0.7);
  const { a } = await setup();
  const { jev, calls } = stub(() => choice('other'));
  const d = await decide(a, { ...jev, threshold: null }, 'routing', { type: 'choice', instructions: 'x', criteria: { other: 'o' } }, {});
  expect(d).toMatchObject({ ok: false, reason: expect.stringContaining('not set') });
  expect(calls).toHaveLength(0);
});

test('risk tier: a typed answer, or a person', async () => {
  const { a } = await setup();
  expect(await classifyRisk(a, stub(() => choice('commitments')).jev, { type: 'fact', field: 'delivery_date' })).toMatchObject({ ok: true, label: 'commitments' });
  expect(await classifyRisk(a, down, { type: 'fact', field: 'delivery_date' })).toMatchObject({ ok: false, unavailable: true });
});

test('extracted fields get a Jev score; low, unreadable and outage fields go to a person', async () => {
  const { a, st, assist } = await setup();
  await receive(a, st, assist, async () => ({ routed: false, reason: 'test' }), { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  const [doc] = await a.dal.find<{ id: string }>('source_documents');
  const read = async () => (await a.dal.find<{ extracted_content: Extraction }>('source_documents', { id: doc.id }))[0].extracted_content;

  const low = stub((s) => ({ type: 'noul', noul: s.field === 'value' ? 0.4 : 0.97 }));
  const r = await scoreExtraction(a, st, low.jev, doc.id);
  expect(r.scored).toBeGreaterThan(0);
  expect(r.needsHuman).toEqual([expect.objectContaining({ field: 'value', reason: expect.stringContaining('0.40') })]);
  const f = (await read()).records[0].fields;
  expect(f.value.confidence).toMatchObject({ score: 0.4 });
  expect(f.item.confidence).toMatchObject({ score: 0.97 });
  expect(low.calls[0].state).toMatchObject({ excerpt: expect.any(String), location: expect.any(String) });

  // outage: nothing is scored, the fields stay as they were, and every one is flagged
  const before = JSON.stringify(await read());
  const o = await scoreExtraction(a, st, down, doc.id);
  expect(o.scored).toBe(0);
  expect(o.needsHuman.length).toBeGreaterThan(0);
  expect(JSON.stringify(await read())).toBe(before);
});

test('PDF fields are scored from the PDF text; image fields stay pending for a person', async () => {
  const { a, st, assist } = await setup();
  const fieldsOf = async (id: string) => (await a.dal.find<{ extracted_content: Extraction }>('source_documents', { id }))[0].extracted_content.records[0].fields;
  const { jev, calls } = stub(() => ({ type: 'noul', noul: 0.9 }));

  const pdf = await receive(a, st, assist, async () => ({ routed: false, reason: 'test' }), { filename: 'price-sheet.pdf', bytes: fixture('price-sheet.pdf') });
  const r = await scoreExtraction(a, st, jev, pdf.ingested.id);
  expect(r.needsHuman).toEqual([]);
  expect(r.scored).toBeGreaterThan(0);
  expect(calls.find((c) => c.state.field === 'item')?.state.excerpt).toBe('WIDGET-D 3.80 USD per unit');
  expect(Object.values(await fieldsOf(pdf.ingested.id)).every((x) => typeof x.confidence === 'object')).toBe(true);

  calls.length = 0;
  const img = await receive(a, st, assist, async () => ({ routed: false, reason: 'test' }), { filename: 'screenshot.png', bytes: fixture('screenshot.png') });
  const ri = await scoreExtraction(a, st, jev, img.ingested.id);
  expect(calls).toHaveLength(0);
  expect(ri.scored).toBe(0);
  expect(Object.values(await fieldsOf(img.ingested.id)).every((x) => x.confidence === 'pending')).toBe(true);
});

test('predictions are tenant-scoped, and only the human label can change', async () => {
  const { db, a } = await setup();
  await decide(a, stub(() => choice('other')).jev, 'routing', { type: 'choice', instructions: 'x', criteria: { other: 'o' } }, {});
  const other = await org(db, 'b@x.test');
  expect(await other.actor.dal.find('jev_predictions')).toHaveLength(0);
  const [p] = await a.dal.find<{ id: string }>('jev_predictions');
  expect(await a.dal.update('jev_predictions', { human_label: 'enquiry' }, { id: p.id })).toBe(1);
  await expect(a.dal.update('jev_predictions', { label: 'x' }, { id: p.id })).rejects.toThrow();
});

// No typed decision may be made by a language model. The only code that talks to a language model is
// the extraction assist (and the eval CLI that runs it over labelled documents), the builder's drafter and the agents' writer (all only draft text or plans); routing, classification,
// confidence and risk tier live in decisions/jev.ts.
test('no typed decision is made by an LLM call (source scan)', () => {
  const root = join(import.meta.dirname, '..');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if (['node_modules', 'tests', '.git', 'storage'].includes(n)) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts")) files.push(p);
    }
  };
  walk(root);
  // Only agents/llm.ts talks to a model provider; no file names one directly.
  const llm = files.filter((f) => /openrouter\.ai|api\.anthropic\.com|claude-[a-z]+-\d|@anthropic-ai/.test(readFileSync(f, 'utf8')));
  expect(llm.map((f) => f.slice(root.length + 1).replaceAll('\\', '/'))).toEqual(['agents/llm.ts']);
  const jevSrc = readFileSync(join(root, 'decisions', 'jev.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  expect(jevSrc).not.toMatch(/anthropic|claude|assist\b|Assist\b/i);
});

test('an item Jev cannot route (outage or unsure) becomes an approval card for a person; a confident one does not', async () => {
  const { a, st, assist } = await setup();
  const wf = await createWorkflow(a, 'Intake');
  const pending = async () => (await a.dal.find<ApprovalRow>('approvals')).filter((x) => x.status === 'pending');

  await receive(a, st, assist, jevRouter(a, st, router().jev, {}, wf), { filename: 'amendment.eml', bytes: fixture('amendment.eml') });
  expect(await pending()).toHaveLength(0);

  await receive(a, st, assist, jevRouter(a, st, stub(() => choice('enquiry', 0.5)).jev, {}, wf), { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  await receive(a, st, assist, jevRouter(a, st, down, {}, wf), { filename: 'prices.xlsx', bytes: fixture('prices.xlsx') });
  const cards = await pending();
  expect(cards).toHaveLength(2);
  const unsure = cards.find((c) => c.proposal.after === 'enquiry')!;
  expect(unsure.proposal.confidence).toEqual({ score: 0.5, reason: expect.stringContaining('not sure enough') });
  expect(unsure.proposal.source.ref).toMatch(/^source_document:/);
  expect(unsure.step_type).toBe('route');
  expect(cards.find((c) => c.proposal.after === null)!.proposal.change).toContain('unavailable');
});

test('fields Jev could not check become one approval card for the document', async () => {
  const { a, st, assist } = await setup();
  const wf = await createWorkflow(a, 'Intake');
  const r = await receive(a, st, assist, async () => ({ routed: false, reason: 'test' }), { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  await scoreExtraction(a, st, stub(() => ({ type: 'noul', noul: 0.99 })).jev, r.ingested.id, wf);
  expect(await a.dal.find('approvals')).toHaveLength(0);
  await scoreExtraction(a, st, stub(() => ({ type: 'noul', noul: 0.3 })).jev, r.ingested.id, wf);
  const cards = await a.dal.find<ApprovalRow>('approvals');
  expect(cards).toHaveLength(1);
  expect(cards[0].step_type).toBe('extract');
  expect(cards[0].status).toBe('pending');
});
