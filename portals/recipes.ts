import { baseName, type Computer, type HandOver, type Step, type Target } from '../evals/portal/agent.ts';
import { describeRead, readFileText, type Transcribe } from '../evals/portal/files.ts';

// Recipes (founder, 13 Nov 2026): a run that worked, written down so the next one needs no model. A step is stored by WHAT was used (its kind and words, and which of its
// kind), never by its number, so it still finds the same button next week; the words of an icon in a table row are the icon's, not the row's. A recipe is proposed by a
// run and used only after an admin approves it. If the site has changed and a step cannot be found, the recipe stops there, says which step, and the model takes over.
export interface RecipeStep { action: string; target?: Target; text?: string; question?: string }

const KEEP = new Set(['login', 'click', 'type', 'select', 'goto', 'scroll', 'wait', 'press', 'hover', 'back', 'reload', 'need_code', 'fill_code', 'read_file']);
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
    const step: RecipeStep = { action };
    if (s.target) step.target = s.target;
    if (typeof s.action.text === 'string' && ['type', 'select', 'goto', 'press', 'wait'].includes(action)) step.text = s.action.text.slice(0, 300);
    if (action === 'read_file' && typeof s.action.text === 'string') step.text = s.action.text;
    if (['click', 'type', 'select', 'hover', 'fill_code'].includes(action) && !step.target) continue; // cannot be found again, so cannot be replayed
    out.push(step);
  }
  return out.filter((s) => s.action !== 'login').length >= 1 && out.length >= 2 ? out : null;
}

export interface ReplayResult { ok: boolean; failedAt?: number; reason?: string; reads: string[]; stepsDone: number; asked?: boolean }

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
  return { ok: true, reads, stepsDone: steps.length };
}
