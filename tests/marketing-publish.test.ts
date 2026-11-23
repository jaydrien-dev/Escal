import type { Ctx } from '../agents/team.ts';
import { expect, test, vi } from 'vitest';
import { runLoops } from '../agents/loops.ts';
import { registerStandingLoops } from '../agents/standing.ts';
import { recordPostResultTool, saveMarketingDocTool, savePostDraftTool } from '../agents/marketing-tools.ts';
import { approve } from '../approvals/approvals.ts';
import { setFlag } from '../config/flags.ts';
import { checkFacebook, keysSet, publish } from '../marketing/connections.ts';
import '../marketing/publish.ts';
import { appDb, org } from './helpers.ts';

const ENV = { META_PAGE_ID: 'page1', META_PAGE_ACCESS_TOKEN: 'secret-token' };
const post = { channel: 'facebook_post', goal: 'first enquiries', audience: 'people nearby', body: 'We are open.' };
const ctx = (a: Awaited<ReturnType<typeof org>>['actor']) => ({ a, seen: new Set<string>(), calcs: [] as string[] }) as unknown as Ctx;
const events = (a: Awaited<ReturnType<typeof org>>['actor']) => a.dal.find<{ content: { status: string; reason: string | null; remote_id: string | null } }>('agent_outputs', { kind: 'post_event' });

test('the Facebook adapter posts with the key from the host, and without keys or an adapter says why instead of pretending', async () => {
  expect(keysSet('facebook_post', {})).toBe(false);
  expect(await publish('facebook_post', { body: 'x' }, {})).toMatchObject({ done: false, reason: expect.stringContaining('META_PAGE_ID') });
  expect(await publish('whatsapp_message', { body: 'x' }, { WHATSAPP_PHONE_NUMBER_ID: 'p', WHATSAPP_ACCESS_TOKEN: 't' })).toMatchObject({ done: false, reason: expect.stringContaining('Not posted by the platform') });
  const fetch = vi.fn(async () => new Response(JSON.stringify({ id: 'page1_99' }), { status: 200 }));
  expect(await publish('facebook_post', { body: 'We are open.' }, ENV, { fetch: fetch as never })).toEqual({ done: true, id: 'page1_99' });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, { body: URLSearchParams }];
  expect(url).toBe('https://graph.facebook.com/v21.0/page1/feed');
  expect(init.body.get('message')).toBe('We are open.');
  const bad = await publish('facebook_post', { body: 'x' }, ENV, { fetch: (async () => new Response('{}', { status: 400 })) as never });
  expect(bad).toMatchObject({ done: false, reason: expect.stringContaining('400') });
});

test('"Do it" on a post: with sending off a person posts it, and the record says so; nothing is called posted that was not', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  expect(await savePostDraftTool.run(post, ctx(a))).toMatch(/Saved as a draft/);
  const [out] = await a.dal.find<{ approval_id: string }>('agent_outputs', { kind: 'post_draft' });
  await approve(a, out.approval_id);
  const [ev] = await events(a);
  expect(ev.content).toMatchObject({ status: 'for_a_person', remote_id: null });
  expect(ev.content.reason).toMatch(/Sending is switched off/);
  expect((await a.dal.find('audit_log', { action: 'post.for_a_person' })).length).toBe(1);
  expect((await a.dal.find('audit_log', { action: 'post.published' })).length).toBe(0);
});

test('a post that was approved but is a person\'s to put up is asked about once, until someone reports how it went', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  await savePostDraftTool.run(post, ctx(a));
  const [out] = await a.dal.find<{ id: string; approval_id: string }>('agent_outputs', { kind: 'post_draft' });
  await approve(a, out.approval_id);
  registerStandingLoops();
  const later = (d: number) => new Date(Date.now() + d * 86_400_000);
  await runLoops(a.dal, null, later(1));
  expect((await a.dal.find('loop_alerts', { loop: 'unconfirmed_posts' })).length).toBe(0); // too soon
  await runLoops(a.dal, null, later(4));
  await runLoops(a.dal, null, later(5));
  const alerts = await a.dal.find<{ source: string }>('loop_alerts', { loop: 'unconfirmed_posts' });
  expect(alerts).toHaveLength(1);
  expect(alerts[0].source).toBe(`agent_output:${out.id}`);
});

test('a result is recorded only from numbers a person gave, for a real post', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  await savePostDraftTool.run(post, ctx(a));
  const [out] = await a.dal.find<{ id: string }>('agent_outputs', { kind: 'post_draft' });
  expect(await recordPostResultTool.run({ post: 'agent_output:nope', said_by: 'Ann' }, ctx(a))).toMatch(/no post has that ref/);
  expect(await recordPostResultTool.run({ post: `agent_output:${out.id}`, said_by: 'Ann' }, ctx(a))).toMatch(/no numbers/);
  expect(await recordPostResultTool.run({ post: `agent_output:${out.id}`, said_by: 'Ann', replies: 4, enquiries: 1 }, ctx(a))).toMatch(/replies 4, enquiries 1.*word of Ann/);
});

test('working papers are checked: a calendar needs real future dates and channels; an outreach list needs pages that were opened', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const c = ctx(a), day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const doc = (args: Record<string, unknown>) => saveMarketingDocTool.run(args, c);
  expect(await doc({ kind: 'calendar', title: 'Launch month', entries: [{ date: '2020-01-01', channel: 'facebook_post', idea: 'x' }, { date: day(1), channel: 'tiktok', idea: 'y' }] })).toMatch(/in the past.*not a channel/);
  expect(await doc({ kind: 'calendar', title: 'Launch month', entries: [{ date: day(3), channel: 'facebook_post', idea: 'Say hello' }, { date: day(1), channel: 'instagram_caption', idea: 'Behind the scenes' }] })).toMatch(/^Saved the calendar/);
  expect(await doc({ kind: 'positioning', title: 'Who for', markdown: 'short' })).toMatch(/needs real content/);
  expect(await doc({ kind: 'site_text', title: 'Home', sections: [{ heading: 'Hello', text: 'We help people nearby.' }] })).toMatch(/^Saved the site text/);
  const rows = [{ name: 'Local group', why: 'Members buy often', source: 'https://example.test/groups' }];
  expect(await doc({ kind: 'outreach_list', title: 'Who to approach', rows })).toMatch(/must be the address of a public page you opened/);
  c.seen.add('page:https://example.test/groups');
  expect(await doc({ kind: 'outreach_list', title: 'Who to approach', rows })).toMatch(/^Saved the outreach list/);
  const cal = (await a.dal.find<{ content: { doc: string; entries: { date: string }[] } }>('agent_outputs', { kind: 'marketing_doc' })).find((x) => x.content.doc === 'calendar')!;
  expect(cal.content.entries[0].date <= cal.content.entries[1].date).toBe(true); // sorted
});

test('with sending on and the keys set, an approved post goes out and the record carries the channel\'s own id', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  await setFlag(a.dal, 'third_party_send', true, 'test');
  await savePostDraftTool.run(post, ctx(a));
  const [out] = await a.dal.find<{ approval_id: string }>('agent_outputs', { kind: 'post_draft' });
  const { applyPost } = await import('../marketing/publish.ts');
  const { getApproval } = await import('../approvals/approvals.ts');
  const ap = await getApproval(a.dal, out.approval_id);
  const ev = await applyPost(a, ap as never, ENV, { fetch: (async () => new Response(JSON.stringify({ id: 'page1_7' }), { status: 200 })) as never });
  expect(ev).toMatchObject({ status: 'published', remote_id: 'page1_7' });
  expect(JSON.stringify(await a.dal.find('audit_log'))).not.toContain('secret-token');
});

test('the Marketing scoreboard counts only what was recorded', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const { helpersView } = await import('../agents/overview.ts');
  const score = async () => (await helpersView(a)).helpers.find((h) => h.agent === 'marketing')!.score;
  expect(await score()).toEqual({ prepared: 0, approved: 0, published: 0, forPerson: 0, results: 0, enquiries: 0 });
  await savePostDraftTool.run(post, ctx(a));
  const [out] = await a.dal.find<{ id: string; approval_id: string }>('agent_outputs', { kind: 'post_draft' });
  await approve(a, out.approval_id);
  await recordPostResultTool.run({ post: `agent_output:${out.id}`, said_by: 'Ann', enquiries: 2 }, ctx(a));
  expect(await score()).toEqual({ prepared: 1, approved: 1, published: 0, forPerson: 1, results: 1, enquiries: 2 });
  expect((await helpersView(a)).helpers.find((h) => h.agent === 'sales')!.score).toBeNull();
});

test('a read-only check of the page and key posts nothing and never shows the key', async () => {
  expect(await checkFacebook({})).toMatchObject({ ok: false, reason: expect.stringContaining('META_PAGE_ID') });
  const fetch = vi.fn(async () => new Response(JSON.stringify({ name: 'My Page', id: 'page1' }), { status: 200 }));
  expect(await checkFacebook(ENV, { fetch: fetch as never })).toEqual({ ok: true, name: 'My Page' });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, { method?: string; headers: Record<string, string> }];
  expect(url).toBe('https://graph.facebook.com/v21.0/page1?fields=name');
  expect(init.method ?? 'GET').toBe('GET');
  const bad = await checkFacebook(ENV, { fetch: (async () => new Response('{}', { status: 401 })) as never });
  expect(bad).toMatchObject({ ok: false, reason: expect.stringContaining('401') });
  expect(JSON.stringify(bad)).not.toContain('secret-token');
});
