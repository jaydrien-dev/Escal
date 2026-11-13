import { baseName, type Computer, type HandOver, type Step, type Target } from '../evals/portal/agent.ts';
import { describeRead, readFileText, type Transcribe } from '../evals/portal/files.ts';

// Recipes (founder, 13 Nov 2026): a run that worked, written down so the next one needs no model. A step is stored by WHAT was used (its kind and words, and which of its
// kind), never by its number, so it still finds the same button next week; the words of an icon in a table row are the icon's, not the row's. A recipe is proposed by a
// run and used only after an admin approves it. If the site has changed and a step cannot be found, the recipe stops there, says which step, and the model takes over.
export interface RecipeStep { action: string; target?: Target; text?: string; question?: string }
/** A value that changes from one run to the next (a date): the recorded step holds {name}, the run supplies it. format: how the site wants it typed. */
export interface RecipeParam { name: string; kind: 'date'; format: 'iso' | 'dmy' | 'dmy-dash'; example: string; label: string }

const KEEP = new Set(['login', 'need_login', 'click', 'type', 'select', 'goto', 'scroll', 'wait', 'press', 'hover', 'back', 'reload', 'need_code', 'fill_code', 'read_file']);
const FAILED = /^(Error|NOT done|That is not|The reply was not|That would change|That tried|There is no|A person gave the code\. It is ready)/;

/** The steps of a run, cleaned: only what worked, in order. A run with a blocked write, or too short to be worth keeping, gives nothing. */
export function recipeFromSteps(steps: Step[]): RecipeStep[] | null {
  const out: RecipeStep[] = [];
  for (const s of steps) {
    const action = String(s.action.action ?? '');
    if (!KEEP.has(action)) continue;
    if (action === 'need_code') { out.push({ action, question: String(s.action.question ?? '').slice(0, 300) }); continue; }
    if (FAILED.test(s.result) || s.result.startsWith('Could not read')) continue;
    if (/^Sign-in|did not work/.test(s.result)) continue;
    const step: RecipeStep = { action: action === 'need_login' ? 'login' : action }; // a recipe signs in with the stored login
    if (s.target) step.target = s.target;
    if (typeof s.action.text === 'string' && ['type', 'select', 'goto', 'press', 'wait'].includes(action)) step.text = s.action.text.slice(0, 300);
    if (action === 'read_file' && typeof s.action.text === 'string') step.text = s.action.text;
    if (['click', 'type', 'select', 'hover', 'fill_code'].includes(action) && !step.target) continue; // cannot be found again, so cannot be replayed
    out.push(step);
  }
  return out.some((s) => s.action !== 'login') ? out : null; // anything past the sign-in is worth keeping, even one click
}

export interface ReplayResult { ok: boolean; failedAt?: number; reason?: string; reads: string[]; stepsDone: number; asked?: boolean; finalPage?: { url: string; text: string } }

/** Where the step's target is on the page now: the same kind and words, the nth of them; failing that, the only thing with those words. */
function find(snap: { elements: { ref: number; role: string; name: string }[] }, t: Target): number | null {
  const same = snap.elements.filter((e) => e.role === t.role && baseName(e.name) === t.name);
  if (same[t.nth]) return same[t.nth].ref;
  if (same.length === 1) return same[0].ref;
  const byName = snap.elements.filter((e) => baseName(e.name) === t.name);
  return byName.length === 1 ? byName[0].ref : null;
}

export async function replay(c: Computer, steps: RecipeStep[], o: { handOver?: HandOver; transcribe?: Transcribe; filesExpected?: number; downloads: () => Promise<number> }): Promise<ReplayResult> {
  const reads: string[] = [];
  let code: string | null = null;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], at = (reason: string, asked = false): ReplayResult => ({ ok: false, failedAt: i + 1, reason, reads, stepsDone: i, asked });
    if (s.action === 'need_code') {
      const given = o.handOver ? await o.handOver(s.question ?? 'A one-time code is needed.') : null;
      if (!given) return at('Nobody gave the one-time code.', true);
      code = given.trim(); continue;
    }
    if (s.action === 'read_file') {
      const f = await c.readFile?.(s.text);
      if (!f) return at('There was no file to read.');
      reads.push(describeRead(f.name, await readFileText(f.name, f.bytes, o.transcribe)));
      continue;
    }
    let r: string;
    if (s.target) {
      const ref = find(await c.snapshot(), s.target);
      if (ref === null) return at(`Could not find the ${s.target.role} "${s.target.name}" any more.`);
      if (s.action === 'fill_code') { if (!code) return at('No code to type.'); r = await c.act({ action: 'type', ref, text: code }); code = null; }
      else r = await c.act({ action: s.action, ref, ...(s.text !== undefined ? { text: s.text } : {}) } as never);
    } else {
      r = await c.act({ action: s.action, ...(s.text !== undefined ? { text: s.text } : {}) } as never);
    }
    if (/^(Error|That would change|That tried)/.test(r)) return at(r.split('\n')[0].slice(0, 160));
    if (s.action === 'login' && !r.startsWith('Signed in')) return at(r.slice(0, 160));
  }
  const n = await o.downloads();
  if (o.filesExpected && n < o.filesExpected) return { ok: false, failedAt: steps.length, reason: `Expected ${o.filesExpected} file(s) but got ${n}.`, reads, stepsDone: steps.length };
  // What the recipe ended on: a job that reads a value off a page has nothing else to hand back.
  const end = await c.snapshot().catch(() => null);
  return { ok: true, reads, stepsDone: steps.length, ...(end ? { finalPage: { url: end.url, text: end.text.slice(0, 3000) } } : {}) };
}

// --- parameters: dates that move ---------------------------------------------------------------------------------------------------------
const DATE = [{ f: 'iso' as const, re: /^(\d{4})-(\d{2})-(\d{2})$/ }, { f: 'dmy' as const, re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/ }, { f: 'dmy-dash' as const, re: /^(\d{1,2})-(\d{1,2})-(\d{4})$/ }];
const pad = (n: number) => String(n).padStart(2, '0');
export function formatDate(d: Date, f: RecipeParam['format']): string {
  const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), day = pad(d.getUTCDate());
  return f === 'iso' ? `${y}-${m}-${day}` : f === 'dmy' ? `${day}/${m}/${y}` : `${day}-${m}-${y}`;
}
/** One date in the words a person uses: a calendar date in any of the three formats, or today, yesterday, tomorrow. Dates are whole days in UTC. */
export function parseDateWord(text: string, now: Date): Date | null {
  const w = text.trim().toLowerCase(), day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (w === 'today') return new Date(day);
  if (w === 'yesterday') return new Date(day - 86_400_000);
  if (w === 'tomorrow') return new Date(day + 86_400_000);
  for (const { f, re } of DATE) {
    const m = w.match(re);
    if (!m) continue;
    const [y, mo, d] = f === 'iso' ? [+m[1], +m[2], +m[3]] : [+m[3], +m[2], +m[1]];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) return dt;
  }
  return null;
}
/** A stretch of days from words: today, yesterday, this/last week (Monday to Sunday), this/last month, last 7 / 30 days. */
export function rangeOf(text: string, now: Date): [Date, Date] | null {
  const w = text.trim().toLowerCase().replace(/\s+/g, ' '), day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()), D = 86_400_000;
  const monday = day - ((now.getUTCDay() + 6) % 7) * D;
  const month = (delta: number) => { const y = now.getUTCFullYear(), m = now.getUTCMonth() + delta; return [new Date(Date.UTC(y, m, 1)), new Date(Date.UTC(y, m + 1, 0))] as [Date, Date]; };
  if (w === 'today') return [new Date(day), new Date(day)];
  if (w === 'yesterday') return [new Date(day - D), new Date(day - D)];
  if (w === 'this week') return [new Date(monday), new Date(monday + 6 * D)];
  if (w === 'last week') return [new Date(monday - 7 * D), new Date(monday - D)];
  if (w === 'this month') return month(0);
  if (w === 'last month') return month(-1);
  const n = w.match(/^last (7|14|30|90) days$/);
  return n ? [new Date(day - (+n[1] - 1) * D), new Date(day)] : null;
}

/** Turns the dates typed in a recorded run into named parameters, so the same recipe can be run for other days. */
export function paramize(steps: RecipeStep[]): { steps: RecipeParam[] extends never ? never : RecipeStep[]; params: RecipeParam[] } {
  const params: RecipeParam[] = [];
  const out = steps.map((s) => {
    if (s.action !== 'type' || !s.text) return s;
    const hit = DATE.find((d) => d.re.test(s.text!.trim()));
    if (!hit || !parseDateWord(s.text, new Date())) return s;
    const name = `date${params.length + 1}`;
    params.push({ name, kind: 'date', format: hit.f, example: s.text.trim(), label: s.target?.name ? s.target.name.replace(/^./, (c) => c.toUpperCase()) : `Date ${params.length + 1}` });
    return { ...s, text: `{${name}}` };
  });
  return { steps: out, params };
}

/** The values for a recipe's parameters from what was asked (a range in words, or dates in any format). What is still missing is returned, to be asked as a form. */
export function resolveParams(params: RecipeParam[], given: Record<string, string> | undefined, now = new Date()): { values: Record<string, string>; missing: RecipeParam[] } {
  const values: Record<string, string> = {}, g = given ?? {};
  const range = g.range ? rangeOf(g.range, now) : null;
  params.forEach((p, i) => {
    const direct = g[p.name] ? parseDateWord(g[p.name], now) : null;
    const d = direct ?? (range ? (i === 0 ? range[0] : i === 1 ? range[1] : null) : null);
    if (d) values[p.name] = formatDate(d, p.format);
  });
  return { values, missing: params.filter((p) => !values[p.name]) };
}

/** The recipe's steps with its {name} placeholders filled in. */
export const fillParams = (steps: RecipeStep[], values: Record<string, string>): RecipeStep[] => steps.map((s) => (s.text ? { ...s, text: s.text.replace(/\{(date\d+)\}/g, (_m, n: string) => values[n] ?? `{${n}}`) } : s));
