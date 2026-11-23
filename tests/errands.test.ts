import { expect, test } from 'vitest';
import { CHAT_COMPLIANCE_TOOLS } from '../agents/compliance-tools.ts';
import { setFlag } from '../config/flags.ts';
import { createClient } from '../chat/clients.ts';
import { say } from '../strategy/strategy.ts';
import { bizView, myBusinessPage } from '../web/mybusiness.ts';
import { setStep } from '../compliance/errands.ts';
import { randomUUID } from 'node:crypto';
import { notePages } from '../agents/team.ts';
import { addErrand } from '../compliance/errands.ts';
import { appDb, org } from './helpers.ts';

// Errands (22 Nov 2026): steps only a person can do. A step the person does needs a page a helper opened; a professional step says who and why; the platform never says "compliant", and "done" is the person's word.
const tool = (name: string) => CHAT_COMPLIANCE_TOOLS.find((t) => t.spec.name === name)!;
const PAGE = 'https://registry.example.test/register';
const world = async (on = true) => {
  const db = await appDb(), o = await org(db), a = o.actor;
  await setFlag(a.dal, 'compliance', on, 'test'); // on by default now: "off" is an admin's choice
  const th = await createClient(a, 'Errand Chat', { email: 'e@client.example.test' });
  await say(a, 'user', 'I finished the registration form this morning.', { threadId: th.threadId });
  const seen = new Set<string>([PAGE]);
  const call = (name: string, args: Record<string, unknown>) => tool(name).run(args, { a, threadId: th.threadId, seen, calcs: [] });
  return { a, call, seen };
};
const errand = { country: 'MY', title: 'Register the business', why: 'It cannot trade before it is registered.', not_known: 'The fee is not on this page.', steps: [{ text: 'Fill in the registration form.', source_url: PAGE, prepared: 'Gather the owner\'s ID and the business address.' }, { text: 'Have the tax position checked.', professional: true, who: 'an accountant', reason: 'The right tax choice depends on how the business earns.' }] };
const idOf = (s: string) => s.match(/errand:([0-9a-f-]{36})/)![1];

test('off until an admin switches it on', async () => {
  const { call } = await world(false);
  for (const n of ['save_errand', 'list_errands', 'mark_errand_step']) expect(await call(n, {})).toMatch(/switched off/);
});

test('a step for the person needs a page the helper opened; a professional step needs who and why; nothing is called compliant', async () => {
  const { a, call } = await world();
  expect(await call('save_errand', { ...errand, steps: [{ text: 'Do it.' }] })).toMatch(/needs the public page/);
  expect(await call('save_errand', { ...errand, steps: [{ text: 'Do it.', source_url: 'https://never-opened.example.test/x' }] })).toMatch(/page you opened/);
  expect(await call('save_errand', { ...errand, steps: [{ text: 'Ask.', professional: true }] })).toMatch(/which kind/);
  expect(await call('save_errand', { ...errand, steps: [{ text: 'Make sure the business is compliant with the rule.', source_url: PAGE }] })).toMatch(/Nothing here is called compliant/);
  expect(await call('save_errand', { ...errand, steps: [] })).toMatch(/1 to 12 steps/);
  const saved = await call('save_errand', errand);
  expect(saved).toMatch(/^Saved \[errand:/);
  expect(await call('save_errand', errand)).toMatch(/already open/);
  const list = await call('list_errands', {});
  expect(list).toContain(`read ${new Date().toISOString().slice(0, 10)}`); // the platform stamps the day
  expect(list).toContain('ask an accountant');
  expect(list).toContain('Not known: The fee is not on this page.');
  expect((await a.dal.find('audit_log', { action: 'errand.added' })).length).toBe(1);
});

test('an empty list says so instead of inventing steps', async () => {
  const { call } = await world();
  expect(await call('list_errands', {})).toMatch(/do not fill the gap from memory/);
});

test('a step is marked only on the person\'s own words from the chat; the last step finishes the errand', async () => {
  const { a, call } = await world();
  const id = idOf(await call('save_errand', errand));
  expect(await call('mark_errand_step', { id, step: 1, status: 'done', quotes: ['I never said that'] })).toMatch(/not found in anything the person wrote/);
  expect(await call('mark_errand_step', { id, step: 1, status: 'done', quotes: ['I finished the registration form'] })).toMatch(/^Marked done/);
  expect(await call('mark_errand_step', { id, step: 9, status: 'done', quotes: ['I finished the registration form'] })).toMatch(/No step has that number/);
  expect(await call('mark_errand_step', { id, step: 2, status: 'not_needed', quotes: ['I finished the registration form'] })).toMatch(/errand is finished/);
  expect((await a.dal.find<{ status: string }>('errands', { id }))[0].status).toBe('done');
  expect((await a.dal.find('audit_log', { action: 'errand.step' })).length).toBe(2);
});

test('the page shows the steps with their source, and the buttons record the person\'s word', async () => {
  const { a, call } = await world();
  const id = idOf(await call('save_errand', errand));
  const html = myBusinessPage({ lang: 'en' } as never, await bizView(a));
  expect(html).toContain('Things only you can do');
  expect(html).toContain(PAGE);
  expect(html).toContain('Ask an accountant');
  expect(html).toContain('I did this');
  await setStep(a, id, 0, 'done', 'profile:me', 'profile:me');
  const after = myBusinessPage({ lang: 'en' } as never, await bizView(a));
  expect(after).toContain('Undo');
});

test('pages a site job really went to are recorded by the platform, so an errand can cite them (found live: it never could)', async () => {
  const { a } = await world();
  const runId = randomUUID(), VISITED = 'https://official.example.test/guide/steps';
  await a.dal.insert('portal_runs', { id: runId, kind: 'computer', goal: 'read the guide', requested_by: 'agent:research', status: 'done', steps: [{ action: { action: 'goto', text: VISITED }, result: 'ok' }] }); // the browser's own goto action carries the address in `text`
  const seen = new Set<string>();
  await notePages({ a, seen } as never, [{ ref: `portal_run:${runId}` }], 'https://official.example.test/start');
  expect(seen.has(VISITED)).toBe(true);
  expect(seen.has('https://official.example.test/start')).toBe(true);
  const step = (url: string) => [{ text: 'Read it.', source_url: url }];
  await expect(addErrand(a, { country: 'MY', title: 'A', why: 'w', steps: step('https://official.example.test/guide/steps/'), opened: seen, by: 'agent:research' })).resolves.toBeTruthy(); // a trailing slash is the same page
  await expect(addErrand(a, { country: 'MY', title: 'B', why: 'w', steps: step('https://not-visited.example.test/x'), opened: seen, by: 'agent:research' })).rejects.toThrow(/page you opened/);
});

test('an official guide the helper downloaded and read can be the source; one it did not read cannot', async () => {
  const { call, seen } = await world();
  seen.add('source_document:11111111-1111-1111-1111-111111111111');
  const ok = await call('save_errand', { country: 'MY', title: 'From a guide', why: 'w', steps: [{ text: 'Follow the guide.', source_ref: 'source_document:11111111-1111-1111-1111-111111111111' }] });
  expect(ok).toMatch(/^Saved/);
  expect(await call('save_errand', { country: 'MY', title: 'Bad', why: 'w', steps: [{ text: 'x.', source_ref: 'source_document:22222222-2222-2222-2222-222222222222' }] })).toMatch(/did not read it/);
  expect(await call('list_errands', {})).toContain('document source_document:11111111');
});

test('guardrails: a near-identical title is a duplicate, there is a cap on open errands, and a start page or an old read is shown as such', async () => {
  const { a, call } = await world();
  expect(await call('save_errand', errand)).toMatch(/^Saved/);
  expect(await call('save_errand', { ...errand, title: ' register the  BUSINESS! ' })).toMatch(/already open/);
  for (let i = 0; i < 14; i++) expect(await call('save_errand', { ...errand, title: `Another errand ${i}` })).toMatch(/^Saved/);
  expect(await call('save_errand', { ...errand, title: 'One too many' })).toMatch(/15 open errands/);
  const { ageDays, broadSource, STALE_DAYS } = await import('../compliance/errands.ts');
  expect(broadSource('https://official.example.test')).toBe(true);
  expect(broadSource('https://official.example.test/')).toBe(true);
  expect(broadSource('https://official.example.test/guide/steps')).toBe(false);
  const old = new Date(Date.now() - (STALE_DAYS + 5) * 86_400_000).toISOString().slice(0, 10);
  expect(ageDays({ read_on: old })).toBeGreaterThan(STALE_DAYS);
  const html = myBusinessPage({ lang: 'en' } as never, { ...(await bizView(a)), law: { ...(await bizView(a)).law, errands: [{ id: 'x', country: 'MY', title: 'Old one', why: 'w', not_known: null, status: 'open', created_by: 't', created_at: old, steps: [{ text: 'Do it.', kind: 'self', source_url: 'https://official.example.test', read_on: old, status: 'todo' }] }] } });
  expect(html).toContain("start page: check the exact page");
  expect(html).toMatch(/Read 3\d days ago: check the page again/);
});
