import { expect, test } from 'vitest';
import { areaHead, areaPage, AREAS } from '../web/areas.ts';
import { page } from '../web/pages.ts';
import { moneyPage, moneyView } from '../web/money.ts';
import { appDb, org } from './helpers.ts';

// Marketing, Money and Admin (founder, 24 Nov 2026): each is its helpers as cards plus what the area produces; all three stay locked, like Clients, until My business is complete.
const c = { lang: 'en' as const, path: '/marketing', admin: true };

test('each area shows only its own helpers as cards, with the log and the bar; none shows a client', async () => {
  const a = (await org(await appDb())).actor;
  const count = (html: string) => (html.match(/class="cl-agent"/g) ?? []).length;
  const mk = await areaPage(a, c, 'marketing', false), ad = await areaPage(a, c, 'admin', false);
  expect(count(mk)).toBe(1); expect(mk).toContain('data-agent="marketing"'); expect(mk).toContain('Where it can post'); expect(mk).toContain('No posts yet');
  expect(count(ad)).toBe(2); expect(ad).toContain('data-agent="admin"'); expect(ad).toContain('data-agent="secretary"'); expect(ad).toContain('Things only you can do');
  const money = await areaHead(a, c, 'money', false);
  expect(count(money)).toBe(1); expect(money).toContain('data-agent="accounting"');
  expect(mk).toContain('class="cl-bar"'); expect(mk).toContain('/talk'); // click a card, a bar opens, a message goes to that helper
  expect(mk).toContain('aria-current="page">Marketing'); // its own tab is the lit one
});

test('the Money tab is the Money page with the same top, lit under its own tab', async () => {
  const a = (await org(await appDb())).actor, head = await areaHead(a, c, 'money', false);
  const html = moneyPage({ ...c, path: '/money' }, await moneyView(a), undefined, undefined, { tab: 'money', head });
  expect(html).toContain('data-agent="accounting"'); expect(html).toContain('aria-current="page">Money'); expect(html).toContain('Owed to you');
  expect(html).not.toContain('href="/organisation/settings">Back'); // no "back to Settings" link inside the tab
});

test('Clients, Marketing, Money and Admin are all shut while the business page is incomplete, and the other tabs are not', () => {
  const html = page({ lang: 'en', path: '/mybusiness', locked: true }, 'x', '<p>hi</p>', 'organisation');
  for (const k of ['Clients', 'Marketing', 'Money', 'Admin']) expect(html).toContain(`aria-disabled="true" title="This opens when your business page is filled in. Talk to your Admin helper in My business.">${k}</span>`);
  for (const href of ['/chat', '/marketing', '/money', '/admin']) expect(html).not.toContain(`href="${href}"`);
  expect(html).toContain('href="/inbox"'); expect(html).toContain('href="/organisation"');
  const open = page({ lang: 'en', path: '/mybusiness' }, 'x', '<p>hi</p>', 'organisation');
  for (const href of ['/chat', '/marketing', '/money', '/admin']) expect(open).toContain(`href="${href}"`);
  expect(AREAS).toEqual(['marketing', 'money', 'admin']);
});
