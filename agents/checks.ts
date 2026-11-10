import type { Writer } from './writer.ts';

// Check before showing (founder, 10 Nov 2026). A draft that goes to a client must rest on the material the helper was given. Two checks, in order,
// before a person ever sees it:
//  1. a free one: every figure in the draft (amount, quantity, percentage, date part) must appear in the material;
//  2. a model one, when the writer offers it: a second look that lists any statement, promise or policy the material does not support.
// A draft that fails is rewritten once without the offending things. If it still fails, the person sees the draft AND a plain list of what to
// check, outside the text itself, so the warning can never be sent to the client by mistake. Nothing here says a draft is right, only that
// it was checked and what is left.

const NUM = /(?<![\w.])\d[\d,]*(?:\.\d+)?(?!\w)/g;
const norm = (s: string) => Number(s.replace(/,/g, ''));

// Figures in the draft that are not in the material. List numbers ("1." at the start of a line) are not figures.
export function unsupportedFigures(draft: string, material: string): string[] {
  const have = new Set((material.match(NUM) ?? []).map(norm));
  const body = draft.split('\n').map((l) => l.replace(/^\s*\d+[.)]\s+/, '')).join('\n');
  return [...new Set((body.match(NUM) ?? []).filter((n) => !have.has(norm(n))))];
}

export interface Checked { text: string; issues: string[]; rewritten: boolean; calls: number }

export async function writeChecked(w: Writer, instructions: string, material: string): Promise<Checked> {
  const look = async (text: string) => [...unsupportedFigures(text, material).map((n) => `the figure ${n} is not in the material`), ...((await w.check?.(text, material).catch(() => [])) ?? [])];
  const per = w.check ? 2 : 1; // a write, and a model look when the writer has one
  let text = (await w.write(instructions, material)).trim();
  let issues = await look(text);
  if (!issues.length) return { text, issues, rewritten: false, calls: per };
  text = (await w.write(`${instructions}\n\nYour first draft had things the material does not support: ${issues.join('; ')}. Write it again without them. Where something is asked that the material does not cover, say the business will check and come back; do not guess.`, material)).trim();
  issues = await look(text);
  return { text, issues, rewritten: true, calls: per * 2 };
}

export const checkLine = (issues: string[]) => (issues.length ? `Check before you send: ${issues.join('; ')}.` : '');
