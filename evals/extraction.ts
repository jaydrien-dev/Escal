import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { sourceOf, transcriptLines, validateRecord, type Assist, type ExtractedRecord, type RawRecord, type Source } from '../extraction/extract.ts';

// Scores extraction against labelled documents (spec 11.3, M7). A labelled document is a file plus
// `<file>.expected.json`: the records a correct extraction returns. Locations in the labels are not
// scored; values are. Nothing here touches a database or a live record.

// price = `value` in the schema. Validity dates are two fields, reported separately.
export const CRITICAL = ['value', 'currency', 'unit', 'item', 'valid_from', 'valid_to'] as const;
export type Critical = (typeof CRITICAL)[number];

export interface Counts { tp: number; fp: number; fn: number }
export interface FieldScore extends Counts { precision: number | null; recall: number | null }
export interface DocResult { file: string; errors: Record<string, number>; fields: Record<Critical, Counts> }
export interface Sample { confidence: number; correct: boolean }

// Called once per predicted critical field, to score it the way production would (Jev). null = not scored.
export type Confidence = (c: { document: string; field: Critical; value: string | number; location: string; excerpt?: string }) => Promise<number | null>;

export interface Report {
  documents: number;
  fields: Record<Critical, FieldScore>;
  errors: Record<string, number>; // by type: wrong_value, missing_value, spurious_value, missed_record, spurious_record, rejected, extraction_failed
  perDocument: DocResult[];
  failures: Record<string, number>; // why extractions failed (for example a missing key), by reason
  samples: Sample[]; // confidence against correctness, for the Jev calibration report
  uncertainty?: { threshold: number; fields: number; flagged: number; wrong: number; wrongFlagged: number };
}

const TYPES: Record<string, string> = { '.eml': 'eml', '.pdf': 'pdf', '.xlsx': 'xlsx', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.txt': 'text' };
const zero = (): Record<Critical, Counts> => Object.fromEntries(CRITICAL.map((f) => [f, { tp: 0, fp: 0, fn: 0 }])) as Record<Critical, Counts>;
const same = (a: unknown, b: unknown) => (typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) : String(a).trim() === String(b).trim());
const lv = (r: RawRecord, f: string): unknown => r[f]?.value; // a label
const pv = (r: ExtractedRecord, f: string): unknown => r.fields[f]?.value; // a prediction
const bump = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };

// Pair each predicted record with the labelled one it most resembles (same item, then most agreeing
// identity fields). Greedy, best pair first. ponytail: a global assignment only matters when one document
// repeats an item with near-identical records; switch to it if the labelled set shows mismatches.
function pair(expected: RawRecord[], got: ExtractedRecord[]): [number, number][] {
  const cands: [number, number, number][] = [];
  expected.forEach((e, i) => got.forEach((g, j) => {
    if (!same(lv(e, 'item'), pv(g, 'item'))) return;
    cands.push([i, j, ['counterparty', 'valid_from', 'valid_to', 'value'].filter((f) => lv(e, f) != null && same(lv(e, f), pv(g, f))).length]);
  }));
  cands.sort((x, y) => y[2] - x[2]);
  const ei = new Set<number>(), gj = new Set<number>(), out: [number, number][] = [];
  for (const [i, j] of cands) if (!ei.has(i) && !gj.has(j)) { ei.add(i); gj.add(j); out.push([i, j]); }
  return out;
}

export interface Scored { result: DocResult; checks: { field: Critical; value: string | number; location: string; correct: boolean }[] }

// Score one document's predictions against its labels.
export function scoreDocument(file: string, expected: RawRecord[], got: ExtractedRecord[], rejected = 0, failed = false): Scored {
  const fields = zero(), errors: Record<string, number> = {}, checks: Scored['checks'] = [];
  if (failed) errors.extraction_failed = 1;
  if (rejected) errors.rejected = rejected;
  const pairs = pair(expected, got);
  const usedE = new Set(pairs.map((p) => p[0])), usedG = new Set(pairs.map((p) => p[1]));
  const note = (f: Critical, g: ExtractedRecord | undefined, correct: boolean) => {
    const x = g?.fields[f];
    if (x) checks.push({ field: f, value: x.value, location: x.source.location, correct });
  };
  for (const [i, j] of pairs) {
    for (const f of CRITICAL) {
      const e = lv(expected[i], f), g = pv(got[j], f);
      if (e != null && g != null && same(e, g)) { fields[f].tp++; note(f, got[j], true); }
      else if (e != null && g != null) { fields[f].fp++; fields[f].fn++; bump(errors, 'wrong_value'); note(f, got[j], false); }
      else if (g != null) { fields[f].fp++; bump(errors, 'spurious_value'); note(f, got[j], false); }
      else if (e != null) { fields[f].fn++; bump(errors, 'missing_value'); }
    }
  }
  expected.forEach((e, i) => {
    if (usedE.has(i)) return;
    bump(errors, 'missed_record');
    for (const f of CRITICAL) if (lv(e, f) != null) fields[f].fn++;
  });
  got.forEach((g, j) => {
    if (usedG.has(j)) return;
    bump(errors, 'spurious_record');
    for (const f of CRITICAL) if (g.fields[f]) { fields[f].fp++; note(f, g, false); }
  });
  return { result: { file, errors, fields }, checks };
}

export interface RunOptions { confidence?: Confidence; uncertainBelow?: number }

// Run an assist over every labelled document in `dir`. Predictions pass through the same validation as
// production (`validateRecord`), so a value with no source reference counts as a rejected record.
export async function runExtraction(dir: string, assist: Assist, opts: RunOptions = {}): Promise<Report> {
  const files = readdirSync(dir).filter((f) => f.endsWith('.expected.json')).map((f) => f.slice(0, -'.expected.json'.length)).sort();
  const total = zero(), errors: Record<string, number> = {}, perDocument: DocResult[] = [], failures: Record<string, number> = {}, samples: Sample[] = [];
  const u = { fields: 0, flagged: 0, wrong: 0, wrongFlagged: 0 };
  for (const file of files) {
    const bytes = readFileSync(join(dir, file));
    const kind = TYPES[extname(file).toLowerCase()];
    if (!kind) throw new Error(`${file}: unknown document type`);
    // The same path as production: a picture or PDF is copied into text first when the assist can, and what it reads is checked against that copy.
    let transcript: string | null = null;
    if ((kind === 'pdf' || kind === 'image') && assist.transcribe) {
      try { transcript = transcriptLines(await assist.transcribe({ kind, bytes, mediaType: bytes[0] === 0xff ? 'image/jpeg' : 'image/png' })).join(String.fromCharCode(10)).trim() || null; }
      catch (e) { if (String(e).includes('HTTP 402')) bump(failures, 'HTTP 402'); }
    }
    const { src, text, mediaType } = sourceOf({ type: kind, transcript }, bytes);
    const expected = JSON.parse(readFileSync(join(dir, `${file}.expected.json`), 'utf8')) as RawRecord[];
    const got: ExtractedRecord[] = [];
    let rejected = 0, failed = false;
    try {
      const raws = await assist.extract({ target: 'prices', documentId: file, kind: transcript ? 'text' : kind, text, mediaType, glossary: [], transcript: transcript ? true : undefined, bytes: !transcript && (kind === 'pdf' || kind === 'image') ? bytes : undefined });
      for (const raw of raws) {
        const r = validateRecord(file, 'prices', raw, src);
        if (typeof r === 'string') rejected++; else got.push(r);
      }
    } catch (e) { failed = true; bump(failures, e instanceof Error ? e.message : String(e)); }
    const { result, checks } = scoreDocument(file, expected, got, rejected, failed);
    perDocument.push(result);
    for (const f of CRITICAL) for (const k of ['tp', 'fp', 'fn'] as const) total[f][k] += result.fields[f][k];
    for (const [k, n] of Object.entries(result.errors)) errors[k] = (errors[k] ?? 0) + n;
    if (opts.confidence) {
      for (const c of checks) {
        const score = await opts.confidence({ document: file, field: c.field, value: c.value, location: c.location, excerpt: excerptOf(src, c.location) });
        const flagged = score === null || score < (opts.uncertainBelow ?? 0);
        u.fields++; if (flagged) u.flagged++;
        if (!c.correct) { u.wrong++; if (flagged) u.wrongFlagged++; }
        if (score !== null) samples.push({ confidence: score, correct: c.correct });
      }
    }
  }
  const fields = Object.fromEntries(CRITICAL.map((f) => {
    const { tp, fp, fn } = total[f];
    return [f, { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn ? tp / (tp + fn) : null }];
  })) as Record<Critical, FieldScore>;
  return {
    documents: files.length, fields, errors, perDocument, failures, samples,
    uncertainty: opts.confidence ? { threshold: opts.uncertainBelow ?? 0, ...u } : undefined,
  };
}

// The line or cell a location points at (text and spreadsheets only; PDF and images have no text for us).
function excerptOf(src: Source, loc: string): string | undefined {
  if (src.cells) return src.cells.get(loc);
  const n = loc.match(/^line (\d+)$/)?.[1];
  return n ? src.lines?.[Number(n) - 1] : undefined;
}

// --- Thresholds ----------------------------------------------------------------------------

const METRICS = ['precision', 'recall'] as const;
export type Thresholds = Record<`extraction_${(typeof METRICS)[number]}`, Record<Critical, number | 'TBD'>>;

export function loadThresholds(path: string): Thresholds {
  const t = JSON.parse(readFileSync(path, 'utf8')) as Thresholds;
  for (const m of METRICS) for (const f of CRITICAL) {
    const v = t[`extraction_${m}`]?.[f];
    if (v !== 'TBD' && !(typeof v === 'number' && Number.isFinite(v))) throw new Error(`${path}: extraction_${m}.${f} must be a number or "TBD"`);
  }
  return t;
}

// What fails the build: a critical-field precision or recall under its threshold, or never measured
// (nothing predicted, or nothing labelled, for that field) when a threshold is set. A TBD threshold is
// not enforced; it is listed in `notSet`.
export function checkThresholds(r: Report, t: Thresholds): { breaches: string[]; notSet: string[] } {
  const breaches: string[] = [], notSet: string[] = [];
  for (const m of METRICS) for (const f of CRITICAL) {
    const min = t[`extraction_${m}`][f];
    if (min === 'TBD') { notSet.push(`${f} ${m}`); continue; }
    const got = r.fields[f][m];
    if (got === null) breaches.push(`${f}: ${m} not measured, needs ${min}`);
    else if (got < min) breaches.push(`${f}: ${m} ${got.toFixed(3)} is below ${min}`);
  }
  return { breaches, notSet };
}

const pct = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));

export function formatReport(r: Report, c?: { breaches: string[]; notSet: string[] }): string {
  const L = [`Extraction report: ${r.documents} documents`, '', 'field        precision  recall  tp  fp  fn'];
  for (const f of CRITICAL) {
    const s = r.fields[f];
    L.push(`${f.padEnd(12)} ${pct(s.precision).padEnd(10)} ${pct(s.recall).padEnd(7)} ${s.tp}   ${s.fp}   ${s.fn}`);
  }
  L.push('', 'errors by type:', ...(Object.keys(r.errors).length ? Object.entries(r.errors).map(([k, n]) => `  ${k}: ${n}`) : ['  none']));
  for (const [why, n] of Object.entries(r.failures)) L.push('', `extraction failed for ${n} documents: ${why}`);
  if (r.uncertainty) {
    const u = r.uncertainty;
    L.push('', `flagged as uncertain (confidence below ${u.threshold}): ${u.flagged} of ${u.fields} values; ${u.wrongFlagged} of ${u.wrong} wrong values`);
  }
  if (c) {
    if (c.notSet.length) L.push('', `thresholds NOT SET (not enforced): ${c.notSet.join(', ')}`);
    if (r.errors.extraction_failed) L.push('', 'NOT A VALID RUN: extraction failed, so nothing here measures accuracy.');
    else L.push('', c.breaches.length ?`FAILED:\n${c.breaches.map((b) => `  ${b}`).join('\n')}` : 'no threshold breached');
  }
  return L.join('\n');
}
