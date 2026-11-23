import type { Actor } from '../accounts/accounts.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';

// Two pieces of wording that say the same thing (founder, 23 Nov 2026: colleagues must not repeat instructions or words). Plain word overlap on words of three letters or more:
// no model, so it is cheap and the same every time. 0 = nothing shared, 1 = the same words.
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
export function overlap(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
}
export const same = (a: string, b: string, at = 0.7) => overlap(a, b) >= at;

// A different phrasing of the same idea ("find three suppliers" / "look up who sells it") shares few words, so words alone cannot tell. Whether two instructions ask for the same piece of work
// is a typed decision, so it is Jev's (never the generation model's), with a labelled suite in fixtures/synthetic/jev-decisions.json (same_task) and a line in evals/routing.ts.
export const SAME_TASK: JevQuestion = {
  type: 'choice',
  instructions: 'Do these two instructions ask for the same piece of work?',
  criteria: {
    same: 'Doing one of them makes the other unnecessary: the same job in other words',
    different: 'They ask for different work, or one asks for something the other does not (another item, another person, another step)',
  },
};
const CLEAR_SAME = 0.7, CLEAR_DIFFERENT = 0.15; // between these two the words cannot tell, so Jev is asked

/** The same piece of work? Clear by words first; in between, Jev decides. Jev unavailable or not sure: not the same, so the work is done rather than silently dropped. */
export async function sameWork(a: Actor, jev: Jev | undefined, x: string, y: string): Promise<boolean> {
  const o = overlap(x, y);
  if (o >= CLEAR_SAME) return true;
  if (o < CLEAR_DIFFERENT || !jev) return false;
  const { decide } = await import('../decisions/jev.ts'); // late: this file is read by the helpers' own modules
  const d = await decide(a, jev, 'classification', SAME_TASK, { first: x.slice(0, 300), second: y.slice(0, 300) });
  return d.ok && d.label === 'same';
}
