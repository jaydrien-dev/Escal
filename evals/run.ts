import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeAssist, type Assist } from '../extraction/extract.ts';
import { checkThresholds, formatReport, loadThresholds, runExtraction } from './extraction.ts';

// npm run evals [-- --dir <labelled dir>] [--thresholds <file>]
// Exit code 1 when a critical-field precision is below its threshold, so a build step can stop on it.
// Thresholds that are TBD are not enforced and are listed in the report.
const ROOT = join(import.meta.dirname, '..');

export async function main(args: string[], assist: Assist): Promise<number> {
  const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const dir = opt('--dir', join(ROOT, 'fixtures', 'labelled'));
  const report = await runExtraction(dir, assist);
  const gate = checkThresholds(report, loadThresholds(opt('--thresholds', join(ROOT, 'config', 'thresholds.json'))));
  // Nothing measured is not a pass once a threshold is set: an unmeasured field counts as a breach.
  console.log(report.documents ? formatReport(report, gate)
    : ['No labelled documents in ' + dir + '. Nothing was measured.', ...(gate.breaches.length ? ['FAILED:', ...gate.breaches] : [])].join('\n'));
  // A run where extraction itself failed measured nothing, so it is never a pass.
  return gate.breaches.length || report.errors.extraction_failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2), claudeAssist());
