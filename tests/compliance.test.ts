import { expect, test } from 'vitest';
import { CHAT_COMPLIANCE_TOOLS } from '../agents/compliance-tools.ts';
import { setFlag } from '../config/flags.ts';
import { createClient } from '../chat/clients.ts';
import { say } from '../strategy/strategy.ts';
import { bizView, myBusinessPage } from '../web/mybusiness.ts';
import { appDb, org } from './helpers.ts';

const tool = (name: string) => CHAT_COMPLIANCE_TOOLS.find((t) => t.spec.name === name)!;
const PAGE = 'https://rules.example.test/registration';
const world = async (on = true, seen: string[] = [PAGE]) => {
  const db = await appDb(), o = await org(db), a = o.actor;
  await setFlag(a.dal, 'compliance', on, 'test'); // on by default now: "off" is an admin's choice
  const th = await createClient(a, 'Rules Chat', { email: 'r@client.example.test' });
  await say(a, 'user', 'Yes, my accountant checked the registration rule last week.', { threadId: th.threadId });
  const set = new Set<string>(seen);
  const call = (name: string, args: Record<string, unknown>) => tool(name).run(args, { a, threadId: th.threadId, seen: set, calcs: [] });
  return { a, call, seen: set };
};
const ok = { country: 'MY', topic: 'Registration', what: 'The page says a business must register before it trades.', source_url: PAGE, not_known: 'Fees are not on this page.' };
const idOf = (s: string) => s.match(/requirement:([0-9a-f-]{36})/)![1];

test('everything is off until an admin switches it on', async () => {
  const { call } = await world(false);
  for (const n of ['save_requirement', 'list_requirements', 'decide_requirement', 'flag_against_requirement']) expect(await call(n, {})).toMatch(/switched off/);
});

test('a requirement needs a page the helper opened; it is never called compliant; the day read is stamped by the platform', async () => {
  const { a, call } = await world();
  expect(await call('save_requirement', { ...ok, source_url: 'https://never-opened.example.test/x' })).toMatch(/page you opened/);
  expect(await call('save_requirement', { ...ok, source_url: 'not a url' })).toMatch(/page you opened/);
  expect(await call('save_requirement', { ...ok, what: 'The business is compliant with the rule.' })).toMatch(/Nothing here is called compliant/);
  const saved = await call('save_requirement', ok);
  expect(saved).toMatch(/^Saved \[requirement:/);
  expect(await call('save_requirement', ok)).toMatch(/already on the list/);
  const list = await call('list_requirements', {});
  expect(list).toContain(`read ${new Date().toISOString().slice(0, 10)}`);
  expect(list).toContain('Not known: Fees are not on this page.');
  expect(list).not.toMatch(/\bcompliant\b/i);
  expect((await a.dal.find('audit_log', { action: 'requirement.added' })).length).toBe(1);
});

test('an empty list says so instead of inventing rules', async () => {
  const { call } = await world();
  expect(await call('list_requirements', {})).toMatch(/do not fill the gap from memory/);
});

test('confirming is the person\'s word, checked against the chat, and only once', async () => {
  const { call } = await world();
  const id = idOf(await call('save_requirement', ok));
  expect(await call('decide_requirement', { id, status: 'confirmed', quotes: ['my accountant never said that'] })).toMatch(/not found in anything the person wrote/);
  expect(await call('decide_requirement', { id, status: 'confirmed', quotes: ['my accountant checked the registration rule'] })).toMatch(/^Marked confirmed/);
  expect(await call('decide_requirement', { id, status: 'dismissed', quotes: ['my accountant checked the registration rule'] })).toMatch(/already confirmed/);
});

test('a flag needs a listed requirement and an item the helper read, and blocks nothing; the page shows it with the source', async () => {
  const { a, call, seen } = await world();
  const id = idOf(await call('save_requirement', ok));
  expect(await call('flag_against_requirement', { requirement: id, item: 'agent_output:draft1', why: 'It makes a claim.' })).toMatch(/did not read/);
  seen.add('agent_output:draft1');
  expect(await call('flag_against_requirement', { requirement: '00000000-0000-0000-0000-000000000000', item: 'agent_output:draft1', why: 'x' })).toMatch(/No requirement/);
  expect(await call('flag_against_requirement', { requirement: id, item: 'agent_output:draft1', why: 'It makes a claim.' })).toMatch(/Nothing was blocked/);
  const v = await bizView(a);
  expect(v.law.rows).toHaveLength(1);
  const html = myBusinessPage({ lang: 'en' } as never, { ...v, plan: v.plan ?? ({ v: 1, sections: {}, changed: null, why: null } as never) });
  expect(html).toContain('What the law asks');
  expect(html).toContain(PAGE);
  expect(html).toContain('It makes a claim.');
  expect(html).not.toMatch(/\bcompliant\b/i);
});

test('one business never sees another\'s requirements', async () => {
  const w1 = await world(), w2 = await world();
  await w1.call('save_requirement', ok);
  expect(await w2.call('list_requirements', {})).toMatch(/No requirements/);
});
