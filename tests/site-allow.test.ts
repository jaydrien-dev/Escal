import { expect, test } from 'vitest';
import { pressAllowed, setSiteAllow, siteAllow } from '../portals/allow.ts';
import { addPortal } from '../portals/portals.ts';
import { appDb, org } from './helpers.ts';

// The site browser may press harmless buttons the owner ticked for that site; anything that pays, orders, sends or deletes always asks (founder, 24 Nov 2026).
test('only ticked, harmless words are pressed without asking, and a money or destructive word always asks', async () => {
  expect(pressAllowed('Submit application', ['submit'])).toBe(true);
  expect(pressAllowed('Submit application', [])).toBe(false); // nothing is allowed by default
  expect(pressAllowed('Submit and pay', ['submit'])).toBe(false);
  expect(pressAllowed('Place order', ['submit', 'confirm'])).toBe(false);
  expect(pressAllowed('Confirm booking', ['confirm'])).toBe(true);
  expect(pressAllowed('Delete account', ['submit'])).toBe(false);
});

test('an admin ticks words for one site, the list keeps only allowed words, and it is audited', async () => {
  const a = (await org(await appDb())).actor;
  const id = await addPortal(a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: 'u', password: 'p', extraOrigins: [], understood: true }).catch(() => null);
  const portal = (await a.dal.find<{ id: string }>('portals'))[0];
  expect(id ?? portal).toBeTruthy();
  expect(await siteAllow(a.dal, portal.id)).toEqual([]);
  await setSiteAllow(a, portal.id, ['submit', 'pay', 'book']); // pay is not a word that can be allowed
  expect(await siteAllow(a.dal, portal.id)).toEqual(['submit', 'book']);
  expect((await a.dal.find('audit_log', { action: 'portal.allow_set' })).length).toBe(1);
  await expect(setSiteAllow(a, '00000000-0000-4000-8000-000000000000', ['submit'])).rejects.toThrow(/no such site/);
});
