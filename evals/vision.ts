import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { meter, modelPrices } from '../agents/llm.ts';
import { llmAssist, type Assist } from '../extraction/extract.ts';
import { CRITICAL, runExtraction, type Report } from './extraction.ts';

// How well a model reads pictures and PDFs (founder, 13 Nov 2026: "a vision model that is good"). Each model reads the same invented, labelled documents
// (fixtures/labelled/vision: clean, tilted, small, low contrast, mixed language, decoy old prices, a note with no prices, a text PDF and a scanned PDF) and is
// scored by rule against the exact answers, never by another model. It only measures: which model to use is the founder's decision (D26), and a model
// must pass this before it is trusted with pictures (CLAUDE.md).
//   node --env-file=.env --experimental-transform-types evals/vision.ts <out.json> [--direct] <model id> [<model id> ...]
// By default a picture or PDF is copied into text first and read from the copy (how the platform works); --direct sends the picture straight to the model.
// One model at a time, and it stops when the provider account is out of credit.

export interface Verdict { mode: 'transcribe' | 'direct'; model: string; documents: number; f1: number; value: { recall: number | null; precision: number | null }; item: { recall: number | null; precision: number | null }; spuriousRecords: number; wrongValues: number; missed: number; rejected: number; failed: number; perDocument: { file: string; ok: boolean; errors: Record<string, number> }[]; seconds: number; calls: number; input: number; output: number; cost: number | null }

// F1 over the critical fields together: a read that misses a price or invents one costs the same as one that gets a number wrong.
export function f1(rep: Report): number {
  let tp = 0, fp = 0, fn = 0;
  for (const f of CRITICAL) { tp += rep.fields[f].tp; fp += rep.fields[f].fp; fn += rep.fields[f].fn; }
  return tp + fp + fn === 0 ? 1 : (2 * tp) / (2 * tp + fp + fn);
}

export async function judge(model: string, mode: 'transcribe' | 'direct' = 'transcribe', dir = join(import.meta.dirname, '..', 'fixtures', 'labelled', 'vision')): Promise<Verdict> {
  process.env.LLM_MODEL = model;
  const real = llmAssist();
  const assist: Assist = mode === 'transcribe' ? real : { get model() { return real.model; }, promptVersion: real.promptVersion, extract: (r) => real.extract(r) }; // direct: no copy, the picture goes straight to the model
  const before = { ...meter }, t0 = Date.now();
  const rep = await runExtraction(dir, assist);
  const failedDocs = rep.perDocument.filter((d) => d.errors.extraction_failed);
  if (Object.keys(rep.failures).some((m) => m.includes('HTTP 402'))) throw new Error('The provider account is out of credit (HTTP 402). Stopping: a result measured after this point would be wrong.');
  const prices = await modelPrices().catch(() => ({} as Record<string, { input: number; output: number }>));
  const input = meter.input - before.input, output = meter.output - before.output, p = prices[model];
  return {
    mode, model, documents: rep.documents, f1: f1(rep), value: { recall: rep.fields.value.recall, precision: rep.fields.value.precision }, item: { recall: rep.fields.item.recall, precision: rep.fields.item.precision },
    spuriousRecords: rep.errors.spurious_record ?? 0, wrongValues: rep.errors.wrong_value ?? 0, missed: (rep.errors.missed_record ?? 0) + (rep.errors.missing_value ?? 0), rejected: rep.errors.rejected ?? 0, failed: failedDocs.length,
    perDocument: rep.perDocument.map((d) => ({ file: d.file, ok: Object.keys(d.errors).length === 0, errors: d.errors })),
    seconds: (Date.now() - t0) / 1000, calls: meter.calls - before.calls, input, output, cost: p ? input * p.input + output * p.output : null,
  };
}

async function main() {
  const args = process.argv.slice(2), direct = args.includes('--direct'), [out, ...named] = args.filter((x) => x !== '--direct'), models = named.length ? named : [process.env.LLM_MODEL ?? ''].filter(Boolean); // no model named: the one in LLM_MODEL
  const results: Verdict[] = [];
  for (const m of models) {
    const v = await judge(m, direct ? 'direct' : 'transcribe');
    results.push(v);
    console.log(`${m} (${v.mode}): F1 ${(v.f1 * 100).toFixed(1)}% · value recall ${pct(v.value.recall)} precision ${pct(v.value.precision)} · wrong ${v.wrongValues} missed ${v.missed} invented ${v.spuriousRecords} rejected ${v.rejected} failed ${v.failed} · ${v.seconds.toFixed(0)}s · ${v.input}+${v.output} tokens · $${v.cost?.toFixed(4)}`);
    for (const d of v.perDocument.filter((x) => !x.ok)) console.log(`    ${d.file}: ${JSON.stringify(d.errors)}`);
    writeFileSync(out, JSON.stringify(results, null, 2));
  }
}
const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
