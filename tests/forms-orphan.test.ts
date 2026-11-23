import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { answerForm, expireOrphanedForms, WAIT_MS } from '../chat/forms.ts';
import { newThread } from '../chat/chat.ts';
import { appDb, org } from './helpers.ts';

// A question whose waiting job is gone (the server restarted) must not stay "open" for ever, and a person who answers it is told why it cannot be answered. Nothing typed is ever stored.
test('an open question with no waiting job is told so, and closed once its wait is long over', async () => {
  const a = (await org(await appDb())).actor;
  const thread = await newThread(a, { title: 'Q', agent: 'admin' });
  const id = randomUUID(); // a row with no waiter in this process: what a restart leaves behind
  await a.dal.insert('form_requests', { id, run_id: null, thread_id: thread, title: 'Which day?', spec: { title: 'Which day?', fields: [{ key: 'd', label: 'Day', type: 'date' }] } });
  await expect(answerForm(a, id, { d: '2026-12-01' }, false)).rejects.toThrow(/server restarted while this question was open/);
  const now = new Date();
  expect(await expireOrphanedForms(a.dal, new Date(+now + 5 * 60_000))).toBe(0); // still inside the wait: left alone
  expect(await expireOrphanedForms(a.dal, new Date(+now + WAIT_MS + 120_000))).toBe(1);
  expect((await a.dal.find<{ status: string }>('form_requests', { id }))[0].status).toBe('expired');
  expect(await expireOrphanedForms(a.dal, new Date(+now + WAIT_MS + 180_000))).toBe(0); // once
  expect((await a.dal.find('audit_log', { action: 'form.expired_orphan' })).length).toBe(1);
  expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain('2026-12-01'); // what was typed is nowhere
});
