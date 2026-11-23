import { expect, test } from 'vitest';
import { overlap, same } from '../agents/similar.ts';

test('the same instruction in other words is the same; a different one is not', () => {
  expect(same('Find three suppliers of item-one and list their prices.', 'List the prices of three suppliers of item-one, and find them')).toBe(true);
  expect(same('Find three suppliers of item-one', 'Prepare a confirmation for the order')).toBe(false);
  expect(overlap('', 'anything')).toBe(0);
  expect(overlap('same words here', 'same words here')).toBe(1);
});
