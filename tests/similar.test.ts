import { expect, test } from 'vitest';
import { overlap, same, sameWork } from '../agents/similar.ts';
import type { Jev } from '../decisions/jev.ts';
import { appDb, org } from './helpers.ts';

test('the same instruction in other words is the same; a different one is not', () => {
  expect(same('Find three suppliers of item-one and list their prices.', 'List the prices of three suppliers of item-one, and find them')).toBe(true);
  expect(same('Find three suppliers of item-one', 'Prepare a confirmation for the order')).toBe(false);
  expect(overlap('', 'anything')).toBe(0);
  expect(overlap('same words here', 'same words here')).toBe(1);
});

// A different phrasing shares few words, so Jev (never the generation model) decides, only when the words cannot tell. Unavailable or unsure means "not the same": the work is done, not dropped.
test('a different phrasing of the same job is decided by Jev, only when the words cannot tell', async () => {
  const a = (await org(await appDb())).actor;
  const asked: unknown[] = [];
  const jev = (choice: string, confidence = 0.95): Jev => ({ threshold: 0.7, client: { async call(state) { asked.push(state); return { model: 'jev-test', answers: { q: { choice, confidence } } }; } } });
  const x = 'Find three suppliers of item-one and list their prices.', y = 'Look up who sells item-one and give me three price options.';
  expect(await sameWork(a, jev('same'), x, y)).toBe(true); expect(asked).toHaveLength(1);
  expect(await sameWork(a, jev('different'), x, y)).toBe(false);
  expect(await sameWork(a, jev('same', 0.4), x, y)).toBe(false); // not sure: not treated as the same
  expect(await sameWork(a, { threshold: 0.7, client: { async call() { throw new Error('down'); } } }, x, y)).toBe(false); // down: not the same
  expect(await sameWork(a, undefined, x, y)).toBe(false);
  asked.length = 0;
  expect(await sameWork(a, jev('different'), x, x)).toBe(true); // identical words: no call
  expect(await sameWork(a, jev('same'), 'Book a time for the next meeting.', 'Find three suppliers of item-one.')).toBe(false); // nothing in common: no call
  expect(asked).toHaveLength(0);
});
