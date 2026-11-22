import { expect, test } from 'vitest';
import { appendAudit } from '../audit/audit.ts';
import { createClient } from '../chat/clients.ts';
import { milestones } from '../plan/milestones.ts';
import { beginBusiness, saveSection, stageOf, startRunning } from '../plan/plan.ts';
import { appDb, org } from './helpers.ts';

const got = async (a: Parameters<typeof milestones>[0]) => Object.fromEntries((await milestones(a)).map((m) => [m.id, m.at]));

test('milestones are read from records only, with their day; nothing is claimed without one', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  expect(Object.values(await got(a)).every((v) => v === null)).toBe(true);
  await createClient(a, 'First Client', { email: 'f@client.example.test' });
  const m = await got(a);
  expect(m.first_client).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(m.first_offer).toBeNull();
  await appendAudit(a.dal, { actor: a.profileId, action: 'payment.marked', entity: 'counterparty:x', after: { status: 'not_received' } });
  expect((await got(a)).first_payment).toBeNull(); // "not received" is not a payment
  await appendAudit(a.dal, { actor: a.profileId, action: 'payment.marked', entity: 'counterparty:x', after: { status: 'received' } });
  expect((await got(a)).first_payment).not.toBeNull();
});

test('running starts only from a written plan, by choice, and is audited; a second start is refused', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  await beginBusiness(a, 'plan');
  await expect(startRunning(a)).rejects.toThrow(/no plan yet/);
  expect((await saveSection(a, { key: 'summary', text: 'We do one thing well.', sources: ['chat_message:x'], by: 'test' })).ok).toBe(true);
  await startRunning(a);
  expect(await stageOf(a)).toBe('running');
  expect((await a.dal.find('audit_log', { action: 'business.stage' })).length).toBeGreaterThan(1);
  await expect(startRunning(a)).rejects.toThrow(/once it has a plan/);
});

test('once running, My business shows the milestones first and then the running overview; before that it shows the start button', async () => {
  const { bizView, myBusinessPage } = await import('../web/mybusiness.ts');
  const db = await appDb(), { actor: a } = await org(db);
  await beginBusiness(a, 'plan');
  await saveSection(a, { key: 'summary', text: 'We do one thing well.', sources: ['chat_message:x'], by: 'test' });
  const c = { lang: 'en' as const, path: '/mybusiness' };
  const before = myBusinessPage(c, await bizView(a));
  expect(before).toContain('Start running the business');
  expect(before).not.toContain('Milestones');
  await startRunning(a);
  const v = await bizView(a);
  expect(v.owner).not.toBeNull();
  const html = myBusinessPage(c, v);
  expect(html).not.toContain('Start running the business');
  const i = html.indexOf('Milestones'), j = html.indexOf('class="card"', i + 20), k = html.indexOf('We do one thing well.');
  expect(i).toBeGreaterThan(0);
  expect(html.indexOf('How the business is doing', i)).toBeGreaterThan(i);
  expect(k).toBeGreaterThan(html.indexOf('How the business is doing', i)); // the plan parts come after the overview
  expect(j).toBeGreaterThan(i);
});
