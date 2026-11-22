import { expect, test } from 'vitest';
import { runAgent, type Computer } from '../evals/portal/agent.ts';

// The sandbox can act like a person (fill in, submit, order). The gate is in code: a button that sends, pays, orders, deletes or closes something waits for a person's yes,
// and a no (or no answer) means it is never pressed. Ordinary buttons need no question.
function stub(button: string) {
  const done: string[] = [];
  const pc: Computer = {
    async snapshot() { return { url: 'https://supplier.example.test/cart', title: 'Cart', text: 'Cart', elements: [{ ref: 1, role: 'textbox', name: 'Quantity' }, { ref: 2, role: 'button', name: button }] } as never; },
    async act(a) { done.push(JSON.stringify(a)); return 'done'; },
  };
  return { pc, done };
}
const script = (...replies: object[]) => { let i = 0; return async () => JSON.stringify(replies[i++] ?? { action: 'done', answer: 'finished' }); };

test('a button that places an order waits for a person; yes presses it, and the card shows what was filled in', async () => {
  const { pc, done } = stub('Place order'); let seen: { button: string; url: string; typed: string[] } | null = null;
  const out = await runAgent(pc, 'order 50 of item-one', script({ action: 'type', ref: 1, text: '50' }, { action: 'click', ref: 2 }) as never, 6, { confirm: async (c) => { seen = c; return true; } });
  expect(seen).toMatchObject({ button: 'Place order', url: 'https://supplier.example.test/cart', typed: ['quantity: 50'] });
  expect(done).toContain(JSON.stringify({ action: 'click', ref: 2 }));
  expect(out.status).toBe('done');
});

test('a no, or no answer, means the button is never pressed and the helper is told', async () => {
  const { pc, done } = stub('Pay now');
  const out = await runAgent(pc, 'pay', script({ action: 'click', ref: 2 }) as never, 6, { confirm: async () => false });
  expect(done).toHaveLength(0);
  expect(out.steps[0].result).toMatch(/NOT done: a person said no/);
});

test('an ordinary button needs no question', async () => {
  const { pc, done } = stub('Next page'); let asked = 0;
  await runAgent(pc, 'look', script({ action: 'click', ref: 2 }) as never, 6, { confirm: async () => { asked++; return true; } });
  expect(asked).toBe(0);
  expect(done).toHaveLength(1);
});
