import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_GATE_MIN_SURE } from '../config/asks.ts';

// Session 27: `npm run evals:jev` and then `npm run evals:approve`. Writes approved-model.json ONLY if the last run was made with the model now set in LLM_MODEL,
// every suite answered everything, and each one is right at least MODEL_GATE_MIN_SURE of the time when Jev is sure. With MODEL_GATE=1 the helpers' automatic work stays off for any other model.
const model = process.env.LLM_MODEL?.trim();
const run = JSON.parse(readFileSync(join(import.meta.dirname, 'last-jev-run.json'), 'utf8')) as { at: string; model?: string; report: { suite: string; errors: number; accuracyWhenSure: number | null }[] };
const bad = run.report.filter((s) => s.errors > 0 || s.accuracyWhenSure === null || s.accuracyWhenSure < MODEL_GATE_MIN_SURE).map((s) => s.suite);
if (!model) { console.error('LLM_MODEL is not set.'); process.exit(1); }
if (run.model !== model) { console.error(`The last run was made with ${run.model ?? 'an unrecorded model'}, not ${model}. Run npm run evals:jev first.`); process.exit(1); }
if (bad.length) { console.error(`Not approved. Below ${MODEL_GATE_MIN_SURE * 100}% when sure, or with errors: ${bad.join('; ')}`); process.exit(1); }
writeFileSync(join(import.meta.dirname, 'approved-model.json'), JSON.stringify({ model, approvedAt: new Date().toISOString(), basedOnRunAt: run.at }, null, 2));
console.log(`${model} approved.`);
