import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { orgState } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// Sign-up, the organisation page and the coloured notification list in a real browser. Screenshots go to SHOT_DIR (org-*.png) so a person can look at them.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('sign-up, create, join and accept, as a person would click through it', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db);
  const code = (await orgState(o.actor)).code!;
  const server = await listen(db, storage(), 0, { jev: { threshold: 0.7, client: { async call() { throw new Error('unused'); } } } } as never);
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const fresh = async (w = 1100, h = 760) => (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    const sam = await fresh();
    await sam.goto(`${base}/chat`);
    expect(new URL(sam.url()).pathname).toBe('/signup');
    await sam.screenshot({ path: join(SHOTS, 'org-1-signup.png') });
    await sam.fill('input[name=name]', 'Sam Lee'); await sam.fill('input[name=email]', 'sam@x.test'); await sam.fill('input[name=password]', PW); await sam.check('input[name=consent]');
    await sam.click('form button.primary'); await sam.waitForURL(/\/(chat|inbox)$/);
    await sam.goto(`${base}/organisation`);
    await sam.screenshot({ path: join(SHOTS, 'org-2-none.png') });
    await sam.click('a[href="/organisation?do=join"]');
    await sam.screenshot({ path: join(SHOTS, 'org-2b-join.png') });
    await sam.fill('input[name=code]', code); await sam.click('form[action="/organisation/join"] button');
    await sam.waitForSelector('text=Sent!');
    await sam.screenshot({ path: join(SHOTS, 'org-3-sent.png') });

    const boss = await fresh();
    await boss.goto(`${base}/login`);
    await boss.fill('input[name=email]', 'a@x.test'); await boss.fill('input[name=password]', PW); await boss.fill('input[name=code]', totpNow(o.secret)); await boss.click('form button.primary');
    await boss.waitForLoadState('load');
    await boss.goto(`${base}/organisation`);
    await boss.screenshot({ path: join(SHOTS, 'org-4-admin.png'), fullPage: true });
    await boss.click('details.notif summary');
    await boss.click('.npop .nrow summary');
    await boss.screenshot({ path: join(SHOTS, 'org-5-bell.png') });

    await boss.goto(`${base}/organisation/settings`); await boss.locator('details.fold').nth(3).locator('summary').click(); await boss.locator('details.fold').nth(5).locator('summary').click(); await boss.screenshot({ path: join(SHOTS, 'org-7-settings.png'), fullPage: true });
    await boss.goto(`${base}/settings`); await boss.locator('details.fold').nth(0).locator('summary').click(); await boss.locator('details.fold').nth(2).locator('summary').click(); await boss.screenshot({ path: join(SHOTS, 'org-8-user-settings.png'), fullPage: true });
    const phone = await fresh(390, 780);
    await phone.goto(`${base}/signup`);
    await phone.screenshot({ path: join(SHOTS, 'org-6-phone-signup.png') });
  } finally { await browser.close(); server.close(); }
}, 120000);
