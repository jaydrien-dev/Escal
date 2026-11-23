import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIENT_MAIL, MAIL_NEEDS } from '../chat/intake.ts';
import { PAYMENT_CHANGE } from '../chat/fraudguard.ts';
import { TRANSCRIPT } from '../agents/secretary.ts';
import { FILE_RELEVANCE } from '../integrations/files.ts';
import { ACTION_QUESTION, JOB_QUESTION, NEW_CLIENT_QUESTION, ROUTE_QUESTION, TEAM_QUESTION } from '../chat/chat.ts';
import { APPROVAL_QUESTION } from '../chat/approve.ts';
import { DIRECTION_QUESTION } from '../plan/direction.ts';
import { JEV_CONFIG, restClient, type JevQuestion } from '../decisions/jev.ts';
import { privacyQuestion } from '../memory/privacy.ts';
import { SAME_TASK } from '../agents/similar.ts';
import { calibrate } from './calibration.ts';

// Jev accuracy on the typed decisions this platform asks every day (spec D8/D9): which helper takes a message, whether a request is a team job,
// and whether something belongs in memory. Run it with `npm run evals:jev` after any
// change to these questions or the helpers. It calls the real Jev (TYPESAFE_API_KEY). It only measures: what counts as good enough is the
// founder's decision (thresholds stay TBD). The examples are synthetic and their labels are provisional until a person confirms them.
const DIR = join(import.meta.dirname, '..', 'fixtures', 'synthetic');
const data = JSON.parse(readFileSync(join(DIR, 'jev-decisions.json'), 'utf8')) as Record<string, [string, string][] | string>;

interface Suite { name: string; question: JevQuestion; state: (text: string) => unknown; examples: [string, string][] }
const suites: Suite[] = [
  { name: 'routing: which helper takes a message', question: ROUTE_QUESTION, state: (t) => ({ request: t }), examples: data.routing as [string, string][] },
  { name: 'team: one helper alone, or several together', question: TEAM_QUESTION, state: (t) => ({ request: t }), examples: data.team_or_solo as [string, string][] },
  { name: 'new client: is this chat about one particular client', question: NEW_CLIENT_QUESTION, state: (t) => ({ request: t }), examples: data.new_client as [string, string][] },
  { name: 'chat: is it work to go and do, or just a question or talk', question: JOB_QUESTION, state: (t) => ({ request: t }), examples: data.task_or_talk as [string, string][] },
  { name: 'client chat: what is being asked for', question: ACTION_QUESTION, state: (t) => ({ request: t }), examples: data.action as [string, string][] },
  { name: 'chat approval: is the message a yes, a no, a change, or neither', question: APPROVAL_QUESTION, state: (t) => ({ request: t }), examples: data.approval_reply as [string, string][] },
  { name: 'plan: does the message change the direction of the business', question: DIRECTION_QUESTION, state: (t) => ({ request: t }), examples: data.direction_change as [string, string][] },
  { name: 'client mail: what does it need from us', question: MAIL_NEEDS, state: (t) => ({ sender: 'buyer@client.example.test', subject: '', text: t }), examples: data.mail_needs as [string, string][] },
  { name: 'files: is this a business document', question: FILE_RELEVANCE, state: (t) => ({ name: t, type: 'application/octet-stream' }), examples: data.file_relevance as [string, string][] },
  { name: 'meetings: is this file a transcript', question: TRANSCRIPT, state: (t) => ({ filename: 'upload', start: t }), examples: data.transcript as [string, string][] },
  { name: 'mail: is it from a client (with the words of the mail)', question: CLIENT_MAIL, state: (t) => JSON.parse(t), examples: data.client_mail as [string, string][] },
  { name: 'mail: asks to change where we pay (fraud guard)', question: PAYMENT_CHANGE, state: (t) => JSON.parse(t), examples: data.payment_change as [string, string][] },
  { name: 'swarm: do two instructions ask for the same piece of work', question: SAME_TASK, state: (t) => JSON.parse(t), examples: data.same_task as [string, string][] },
  { name: 'privacy: may this go in memory', question: privacyQuestion([]), state: (t) => ({ type: 'fact', entity_key: 'supplier-a', field: 'note', value: t }), examples: data.privacy as [string, string][] },
];

async function mapLimit<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length); let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < xs.length) { const i = next++; out[i] = await f(xs[i]); } }));
  return out;
}

export interface Row { suite: string; text: string; want: string; got: string | null; confidence: number | null; error?: string }

export async function run(call = restClient(), threshold = JEV_CONFIG.confidenceThreshold) {
  const rows: Row[] = [];
  for (const s of suites) {
    rows.push(...(await mapLimit(s.examples, 4, async ([want, text]): Promise<Row> => {
      try {
        const a = (await call.call(s.state(text), { q: s.question })).answers.q as { choice?: string; confidence?: number };
        return { suite: s.name, text, want, got: a.choice ?? null, confidence: typeof a.confidence === 'number' ? a.confidence : null };
      } catch (e) { return { suite: s.name, text, want, got: null, confidence: null, error: e instanceof Error ? e.message : String(e) }; }
    })));
  }
  const report = suites.map((s) => {
    const mine = rows.filter((r) => r.suite === s.name), answered = mine.filter((r) => r.got !== null);
    const right = answered.filter((r) => r.got === r.want);
    const sure = answered.filter((r) => (r.confidence ?? 0) >= (threshold ?? 0));
    const sureRight = sure.filter((r) => r.got === r.want);
    const cal = calibrate(answered.map((r) => ({ correct: r.got === r.want, confidence: r.confidence ?? 0 })) as never, 5, threshold);
    return {
      suite: s.name, total: mine.length, answered: answered.length, errors: mine.length - answered.length,
      accuracy: answered.length ? right.length / answered.length : null,
      sure: sure.length, accuracyWhenSure: sure.length ? sureRight.length / sure.length : null,
      unsureShare: answered.length ? 1 - sure.length / answered.length : null, ece: cal.ece,
      wrong: answered.filter((r) => r.got !== r.want).map((r) => ({ text: r.text, want: r.want, got: r.got, confidence: r.confidence })),
    };
  });
  return { threshold, report, rows };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('routing.ts')) {
  const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
  const { threshold, report, rows } = await run();
  console.log(`Jev accuracy on synthetic, provisionally labelled examples (confidence threshold ${threshold})\n`);
  for (const r of report) {
    console.log(`${r.suite}\n  answered ${r.answered}/${r.total}${r.errors ? ` (${r.errors} errors)` : ''} · accuracy ${pct(r.accuracy)} · sure (≥ threshold) ${r.sure}, accuracy when sure ${pct(r.accuracyWhenSure)} · unsure share ${pct(r.unsureShare)} · calibration error ${r.ece === null ? 'n/a' : r.ece.toFixed(2)}`);
    for (const w of r.wrong) console.log(`    wrong: "${w.text}"  wanted ${w.want}, got ${w.got} (${w.confidence?.toFixed(2)})`);
  }
  writeFileSync(join(import.meta.dirname, 'last-jev-run.json'), JSON.stringify({ at: new Date().toISOString(), model: process.env.LLM_MODEL?.trim(), threshold, report }, null, 2));
  const failed = rows.filter((r) => r.error);
  if (failed.length) console.log(`\n${failed.length} calls failed, e.g. ${failed[0].error}`);
}
