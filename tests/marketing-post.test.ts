import { expect, test } from 'vitest';
import { CHAT_MARKETING_TOOLS } from '../agents/marketing-tools.ts';
import { checkPost } from '../marketing/channels.ts';
import { appDb, org } from './helpers.ts';

const tool = CHAT_MARKETING_TOOLS[0];

test('channel limits are checked by the platform', () => {
  expect(checkPost('instagram_caption', { body: 'Hello #a' })).toEqual([]);
  expect(checkPost('instagram_caption', { body: 'x'.repeat(2201) })[0]).toMatch(/2201 characters; the limit is 2200/);
  expect(checkPost('google_search_ad', { headlines: ['One', 'Two'], descriptions: ['d'] }).join(' ')).toMatch(/at least 3 headlines.*at least 2 descriptions/);
  expect(checkPost('nowhere', { body: 'x' })[0]).toMatch(/not a channel/);
});

test('a post is saved as a draft that waits for a person, honest about what it rests on, and publishes nothing', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const ctx = { a, seen: new Set<string>(), calcs: [] as string[] };
  const base = { channel: 'facebook_post', goal: 'get first enquiries', audience: 'people nearby', body: 'We are open.' };
  expect(await tool.run({ ...base, body: '' }, ctx)).toMatch(/^Not saved.*needs a text/);
  expect(await tool.run({ ...base, basis: ['memory_item:abc'] }, ctx)).toMatch(/^Not saved.*did not read/);
  const ok = await tool.run(base, ctx);
  expect(ok).toMatch(/Saved as a draft waiting for a person/);
  expect(ok).toMatch(/Nothing was published yet/);
  expect(ok).toMatch(/not backed by a record/);
  const [out] = await a.dal.find<{ id: string; kind: string; approval_id: string; content: { status: string; grounded: boolean } }>('agent_outputs', { kind: 'post_draft' });
  expect(out.approval_id).toBeTruthy();
  expect(out.content).toMatchObject({ status: 'draft', grounded: false });
  const [ap] = await a.dal.find<{ status: string }>('approvals', { id: out.approval_id });
  expect(ap.status).toBe('pending');
  expect(ctx.seen.has(`agent_output:${out.id}`)).toBe(true); // what it just saved can be cited in its report (found live: otherwise a finished job was marked stopped)
});
