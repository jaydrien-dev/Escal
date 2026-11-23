import { expect, test } from 'vitest';
import { runAgent, type Computer } from '../evals/portal/agent.ts';

// The sandbox can act like a person (fill in, submit, order). The gate is in code: a button that sends, pays, orders, deletes or closes something waits for a person's yes,
// and a no (or no answer) means it is never pressed. Ordinary buttons need no question.
function stub(button: string, role = 'button') {
  const done: string[] = [];
  const pc: Computer = {
    async snapshot() { return { url: 'https://supplier.example.test/cart', title: 'Cart', text: 'Cart', elements: [{ ref: 1, role: 'textbox', name: 'Quantity' }, { ref: 2, role, name: button }] } as never; },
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

test('Register and Apply are also ordinary menu entries: a link never asks, a button asks only after something was typed or chosen', async () => {
  const link = stub('Register your business', 'link'); let asked = 0;
  await runAgent(link.pc, 'read the steps', script({ action: 'click', ref: 2 }) as never, 6, { confirm: async () => { asked++; return true; } });
  expect(asked).toBe(0);
  expect(link.done).toHaveLength(1);
  const menu = stub('Register a Business', 'button');
  await runAgent(menu.pc, 'read the steps', script({ action: 'click', ref: 2 }) as never, 6, { confirm: async () => { asked++; return true; } });
  expect(asked).toBe(0); // nothing typed: a menu, not a form
  const form = stub('Register a Business', 'button');
  await runAgent(form.pc, 'register', script({ action: 'type', ref: 1, text: 'Acme' }, { action: 'click', ref: 2 }) as never, 6, { confirm: async () => { asked++; return false; } });
  expect(asked).toBe(1); // a form was filled in, so it asks, and a no means it is never pressed
  expect(form.done.filter((d) => d.includes('"click"'))).toHaveLength(0);
});
