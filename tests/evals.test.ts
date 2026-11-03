import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { calibrate, jevConfidence, predictionCalibration } from '../evals/calibration.ts';
import { CRITICAL, checkThresholds, loadThresholds, runExtraction, type Report } from '../evals/extraction.ts';
import { main } from '../evals/run.ts';
import { summarise, validateLabel, type Label } from '../evals/rubric.ts';
import type { Jev } from '../decisions/jev.ts';
import type { Assist, RawRecord } from '../extraction/extract.ts';
import { appDb, org } from './helpers.ts';

const ROOT = join(import.meta.dirname, '..');
const DIR = join(ROOT, 'fixtures', 'synthetic');
const TEST_THRESHOLDS = join(import.meta.dirname, 'eval-thresholds.json');

// Stands in for claude-sonnet-5-5: replays the labels, optionally altered.
const replay = (over?: (file: string, recs: RawRecord[]) => RawRecord[]): Assist => ({
  model: 'claude-sonnet-5-5', promptVersion: 'test',
  async extract(req) {
    const recs = JSON.parse(readFileSync(join(DIR, `${req.documentId}.expected.json`), 'utf8')) as RawRecord[];
    return over ? over(req.documentId, recs) : recs;
  },
});

// One of each kind of mistake, in different documents.
const flawed = replay((f, r) => {
  if (f === 'amendment.eml') { r[0].unit.value = 'per kg'; delete r[0].valid_to; } // wrong_value, missing_value
  if (f === 'mixed-language.eml') r[0].unit = { value: 'per unit', location: r[0].item.location }; // spurious_value
  if (f === 'multi-supplier.eml') r.pop(); // missed_record
  if (f === 'pasted.txt') r.push({ ...r[0], item: { ...r[0].item, value: 'GHOST-1' } }); // spurious_record
  if (f === 'prices.xlsx') r.push({}); // rejected by validation
  return r;
});

test('the runner reports every critical field, and a perfect run scores 1', async () => {
  const r = await runExtraction(DIR, replay());
  expect(r.documents).toBe(9);
  expect(Object.keys(r.fields)).toEqual([...CRITICAL]);
  for (const f of CRITICAL) { expect(r.fields[f].precision).toBe(1); expect(r.fields[f].recall).toBe(1); }
  expect(r.errors).toEqual({});
});

test('hard cases are in the set', () => {
  const have = readdirSync(DIR);
  for (const f of ['amendment.eml', 'mid-validity-change.eml', 'pdf-attachment.eml', 'screenshot.png', 'multi-supplier.eml', 'mixed-language.eml']) {
    expect(have).toContain(f);
    expect(have).toContain(`${f}.expected.json`);
  }
});

test('errors are counted by type, and move precision and recall', async () => {
  const base = await runExtraction(DIR, replay());
  const r = await runExtraction(DIR, flawed);
  expect(r.errors).toEqual({ wrong_value: 1, missing_value: 1, spurious_value: 1, missed_record: 1, spurious_record: 1, rejected: 1 });
  const doc = (f: string) => r.perDocument.find((d) => d.file === f)!;
  expect(doc('amendment.eml').errors).toEqual({ wrong_value: 1, missing_value: 1 });
  expect(doc('multi-supplier.eml').errors).toEqual({ missed_record: 1 });
  // A dropped record and a made-up record both touch item and price.
  for (const f of ['item', 'value'] as const) {
    expect(r.fields[f]).toMatchObject({ tp: base.fields[f].tp - 1, fp: base.fields[f].fp + 1, fn: base.fields[f].fn + 1 });
    expect(r.fields[f].precision).toBeLessThan(1);
  }
  expect(r.fields.valid_to.fn).toBe(base.fields.valid_to.fn + 2); // the dropped field and the dropped record
});

test('a failed extraction is an error, not a crash', async () => {
  const r = await runExtraction(DIR, { ...replay(), extract: async () => { throw new Error('down'); } });
  expect(r.errors.extraction_failed).toBe(9);
  expect(r.fields.value.recall).toBe(0);
  expect(r.failures).toEqual({ down: 9 });
  // The CLI says why, and a run that measured nothing is not a pass even with TBD thresholds.
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main(['--dir', DIR], { ...replay(), extract: async () => { throw new Error('ANTHROPIC_API_KEY is not set'); } })).toBe(1);
  expect(String(log.mock.calls)).toMatch(/extraction failed for 9 documents: ANTHROPIC_API_KEY is not set/);
  log.mockRestore();
});

test('how often the system flags its own uncertainty, and the samples for calibration', async () => {
  const r = await runExtraction(DIR, flawed, {
    uncertainBelow: 0.7,
    confidence: async (c) => (c.document === 'amendment.eml' && c.field === 'unit' ? 0.2 : c.document === 'price-sheet.pdf' ? null : 0.9),
  });
  const pdfValues = 6; // price-sheet.pdf has no readable excerpt: unscored, so flagged
  expect(r.uncertainty).toMatchObject({ threshold: 0.7, flagged: 1 + pdfValues, wrong: 7, wrongFlagged: 1 });
  expect(r.samples.filter((s) => s.confidence === 0.2)).toEqual([{ confidence: 0.2, correct: false }]);
  expect(r.samples).toHaveLength(r.uncertainty!.fields - pdfValues);
});

test('an impossibly high threshold fails the build', async () => {
  const r = await runExtraction(DIR, replay());
  expect(checkThresholds(r, loadThresholds(TEST_THRESHOLDS)).breaches).toHaveLength(CRITICAL.length * 2); // precision and recall
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main(['--dir', DIR, '--thresholds', TEST_THRESHOLDS], replay())).toBe(1);
  expect(log.mock.calls.join('\n')).toMatch(/FAILED/);
  log.mockRestore();
});

test('a field nothing was extracted for fails a set threshold; TBD is not enforced', () => {
  const none = { documents: 0, fields: Object.fromEntries(CRITICAL.map((f) => [f, { tp: 0, fp: 0, fn: 0, precision: null, recall: null }])) } as unknown as Report;
  const t = (v: number | 'TBD') => {
    const all = Object.fromEntries(CRITICAL.map((f) => [f, v]));
    return { extraction_precision: all, extraction_recall: all } as never;
  };
  expect(checkThresholds(none, t(0.1)).breaches).toHaveLength(CRITICAL.length * 2);
  const tbd = checkThresholds(none, t('TBD'));
  expect(tbd.breaches).toEqual([]);
  expect(tbd.notSet).toHaveLength(CRITICAL.length * 2);
});

// Founder, 3 Nov 2026: money and commitment fields (price, currency, unit, both validity dates) need 0.99;
// item needs 0.70; the same bars for precision and recall. Being tuned during testing.
test('config/thresholds.json holds the founder values, and the real gate uses them', async () => {
  const raw = loadThresholds(join(ROOT, 'config', 'thresholds.json'));
  for (const m of ['extraction_precision', 'extraction_recall'] as const) {
    expect(raw[m]).toEqual({ value: 0.99, currency: 0.99, unit: 0.99, item: 0.7, valid_from: 0.99, valid_to: 0.99 });
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main(['--dir', DIR], replay())).toBe(0); // a perfect run passes
  expect(await main(['--dir', DIR], flawed)).toBe(1); // a few mistakes in money fields fail it
  expect(String(log.mock.calls)).toMatch(/value: precision 0\.9\d+ is below 0\.99/);
  log.mockRestore();
});

test('item has the lower bar: a run that only gets items slightly wrong still passes on item', async () => {
  const r = await runExtraction(DIR, replay((f, recs) => (f === 'multi-supplier.eml' ? recs.slice(0, 2) : recs)));
  const gate = checkThresholds(r, loadThresholds(join(ROOT, 'config', 'thresholds.json')));
  expect(r.fields.item.recall).toBeGreaterThanOrEqual(0.7);
  expect(gate.breaches.some((b) => b.startsWith('item'))).toBe(false);
  expect(gate.breaches.some((b) => b.startsWith('value: recall'))).toBe(true);
});

test('a TBD threshold is not enforced; an empty labelled set fails once one is set', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'escal-'));
  const tbd = join(empty, 'tbd.json');
  const all = Object.fromEntries(CRITICAL.map((f) => [f, 'TBD']));
  writeFileSync(tbd, JSON.stringify({ extraction_precision: all, extraction_recall: all }));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await main(['--dir', DIR, '--thresholds', tbd], flawed)).toBe(0);
  expect(String(log.mock.calls)).toMatch(/NOT SET/);
  expect(await main(['--dir', empty, '--thresholds', tbd], replay())).toBe(0);
  expect(await main(['--dir', empty], replay())).toBe(1); // real thresholds, nothing measured
  expect(log.mock.calls.at(-1)![0]).toMatch(/FAILED/);
  log.mockRestore();
});

test('a threshold that is neither a number nor TBD is refused', () => {
  expect(() => loadThresholds(join(ROOT, 'package.json'))).toThrow(/extraction_precision/);
});

test('calibration buckets confidence against observed accuracy', () => {
  const s = [0.95, 0.95, 0.95, 0.95].map((confidence, i) => ({ confidence, correct: i < 3 }))
    .concat([0.55, 0.55].map((confidence, i) => ({ confidence, correct: i < 1 })));
  const c = calibrate(s, 10, 0.7);
  expect(c.buckets).toHaveLength(10);
  expect(c.buckets[9]).toMatchObject({ count: 4, accuracy: 0.75 });
  expect(c.buckets[9].meanConfidence).toBeCloseTo(0.95);
  expect(c.buckets[5]).toMatchObject({ count: 2, accuracy: 0.5 });
  expect(c.buckets[0]).toMatchObject({ count: 0, accuracy: null });
  expect(c.ece).toBeCloseTo((4 / 6) * 0.2 + (2 / 6) * 0.05);
  expect(c.threshold).toEqual({ value: 0.7, atOrAbove: { count: 4, accuracy: 0.75 }, below: { count: 2, accuracy: 0.5 } });
  expect(calibrate([]).ece).toBeNull();
  expect(calibrate([{ confidence: 1, correct: true }]).buckets[9].count).toBe(1); // 1.0 lands in the top bucket
});

test('Jev calibration is read from decisions a person has labelled, per kind and per organisation', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const { actor: other } = await org(db, 'b@y.test');
  const add = async (kind: string, label: string, confidence: number, human?: string) => {
    const id = randomUUID();
    await a.dal.insert('jev_predictions', { id, kind, question: 'q', state: {}, label, confidence, answer: {}, model: 'm', sdk_version: 's' });
    if (human) await a.dal.update('jev_predictions', { human_label: human }, { id });
  };
  await add('routing', 'enquiry', 0.9, 'enquiry');
  await add('routing', 'document', 0.8, 'enquiry');
  await add('routing', 'other', 0.6);
  await add('risk_tier', 'money', 0.95, 'money');
  const r = await predictionCalibration(a, 0.7);
  expect(Object.keys(r)).toEqual(['risk_tier', 'routing']);
  expect(r.routing).toMatchObject({ total: 2, unlabelled: 1 });
  expect(r.routing.buckets[9].accuracy).toBe(1);
  expect(r.routing.buckets[8].accuracy).toBe(0);
  expect(r.routing.threshold!.atOrAbove).toEqual({ count: 2, accuracy: 0.5 });
  expect(await predictionCalibration(other)).toEqual({});
});

test('the eval asks Jev what production asks, and what Jev cannot read is not scored', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const jev = (noul: number): Jev => ({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test', answers: { q: { noul } } }) } });
  const c = { document: 'd', field: 'value' as const, value: 4.35, location: 'line 6' };
  expect(await jevConfidence(a, jev(0.9))({ ...c, excerpt: 'Widget 4.35' })).toBe(0.9);
  expect(await jevConfidence(a, jev(0.3))({ ...c, excerpt: 'Widget 4.35' })).toBe(0.3); // low, still a score
  expect(await jevConfidence(a, jev(0.9))(c)).toBeNull(); // no excerpt
  const down: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
  expect(await jevConfidence(a, down)({ ...c, excerpt: 'x' })).toBeNull();
});

test('rubric and label template exist; a label needs a human and every answer', () => {
  expect(existsSync(join(ROOT, 'evals', 'human-label-template.json'))).toBe(true);
  const rubric = JSON.parse(readFileSync(join(ROOT, 'evals', 'rubric.json'), 'utf8')) as { outputs: Record<string, { criteria: { id: string }[] }> };
  expect(Object.keys(rubric.outputs)).toEqual(['quote', 'reply', 'campaign', 'strategy_note']);
  const label = (over: Partial<Label> = {}): Label => ({
    output_id: 'q1', output_type: 'quote', labelled_by: 'Sam Reviewer', labelled_at: '2026-11-03',
    answers: Object.fromEntries(rubric.outputs.quote.criteria.map((c) => [c.id, 'pass'])), ...over,
  });
  expect(validateLabel(label())).toEqual([]);
  expect(validateLabel(label({ labelled_by: 'claude-sonnet-5-5 model' }))).toContain('a model cannot be the labeller');
  expect(validateLabel(label({ labelled_by: '' }))).toContain('no human labeller named');
  expect(validateLabel(label({ answers: {} }))).toContain('no answer for prices_sourced');
  expect(validateLabel(label({ output_type: 'poem' }))).toEqual(['unknown output type poem']);
  const s = summarise([label(), label({ output_id: 'q2', answers: { ...label().answers, margin_checked: 'fail' } })]);
  expect(s.quote).toMatchObject({ labelled: 2, criticalFailures: 1 });
  expect(s.quote.criteria.margin_checked).toEqual({ pass: 1, fail: 1, passRate: 0.5 });
  expect(() => summarise([label({ labelled_by: '' })])).toThrow(/human labeller/);
});
