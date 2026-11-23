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
