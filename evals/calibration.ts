import type { Actor } from '../accounts/accounts.ts';
import { CONFIDENCE_QUESTION, decide, type Jev } from '../decisions/jev.ts';
import type { Confidence, Sample } from './extraction.ts';

// Does Jev's confidence match how often it is right? Samples are bucketed by stated confidence;
// each bucket reports the mean confidence and the observed accuracy. Spec 11A.5 / M7, decision D9.
// This only reports. What counts as good enough is a founder decision (thresholds stay TBD).

export interface Bucket { from: number; to: number; count: number; meanConfidence: number | null; accuracy: number | null }
export interface Calibration {
  total: number;
  buckets: Bucket[];
  ece: number | null; // expected calibration error: count-weighted mean gap between confidence and accuracy
  threshold?: { value: number; atOrAbove: { count: number; accuracy: number | null }; below: { count: number; accuracy: number | null } };
}

const acc = (s: Sample[]) => (s.length ? s.filter((x) => x.correct).length / s.length : null);

export function calibrate(samples: Sample[], buckets = 10, threshold?: number | null): Calibration {
  const by: Sample[][] = Array.from({ length: buckets }, () => []);
  for (const s of samples) by[Math.min(Math.floor(s.confidence * buckets), buckets - 1)].push(s);
  const rows = by.map((b, i): Bucket => ({
    from: i / buckets, to: (i + 1) / buckets, count: b.length,
    meanConfidence: b.length ? b.reduce((n, s) => n + s.confidence, 0) / b.length : null, accuracy: acc(b),
  }));
  const ece = samples.length ? rows.reduce((n, r) => n + (r.count / samples.length) * Math.abs((r.accuracy ?? 0) - (r.meanConfidence ?? 0)), 0) : null;
  const out: Calibration = { total: samples.length, buckets: rows, ece };
  if (threshold != null) {
    const hi = samples.filter((s) => s.confidence >= threshold), lo = samples.filter((s) => s.confidence < threshold);
    out.threshold = { value: threshold, atOrAbove: { count: hi.length, accuracy: acc(hi) }, below: { count: lo.length, accuracy: acc(lo) } };
  }
  return out;
}

// Jev decisions a person has already labelled (`jev_predictions.human_label`), by kind. Correct means
// Jev's label equals the person's. Rows with no human label yet are counted, not scored.
export async function predictionCalibration(a: Actor, threshold?: number | null): Promise<Record<string, Calibration & { unlabelled: number }>> {
  const rows = await a.dal.find<{ kind: string; label: string; confidence: number; human_label: string | null }>('jev_predictions');
  const out: Record<string, Calibration & { unlabelled: number }> = {};
  for (const kind of [...new Set(rows.map((r) => r.kind))].sort()) {
    const mine = rows.filter((r) => r.kind === kind);
    const labelled = mine.filter((r) => r.human_label !== null);
    out[kind] = { ...calibrate(labelled.map((r) => ({ confidence: r.confidence, correct: r.label === r.human_label })), 10, threshold), unlabelled: mine.length - labelled.length };
  }
  return out;
}

// Production's confidence question for one extracted value, for the extraction runner. Jev cannot
// read PDF or image content yet, so those values (no excerpt) are not scored and count as flagged.
export const jevConfidence = (a: Actor, jev: Jev): Confidence => async (c) => {
  if (c.excerpt === undefined) return null;
  const d = await decide(a, jev, 'confidence', CONFIDENCE_QUESTION, { field: c.field, value: c.value, location: c.location, excerpt: c.excerpt });
  return d.ok || d.confidence !== undefined ? d.confidence! : null;
};

export function formatCalibration(c: Calibration, title = 'Jev calibration'): string {
  const f = (x: number | null) => (x === null ? '   -' : x.toFixed(2));
  const L = [`${title}: ${c.total} scored`, 'confidence    count  mean conf  accuracy'];
  for (const b of c.buckets) L.push(`${b.from.toFixed(1)}-${b.to.toFixed(1)}   ${String(b.count).padStart(8)}  ${f(b.meanConfidence).padStart(9)}  ${f(b.accuracy).padStart(8)}`);
  L.push(`expected calibration error: ${c.ece === null ? 'n/a' : c.ece.toFixed(3)}`);
  if (c.threshold) L.push(`at or above ${c.threshold.value}: ${c.threshold.atOrAbove.count} scored, accuracy ${f(c.threshold.atOrAbove.accuracy)}; below: ${c.threshold.below.count}, accuracy ${f(c.threshold.below.accuracy)}`);
  return L.join('\n');
}
