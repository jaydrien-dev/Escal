import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// The allowance section of Settings and the getting-started steps, in a real browser. Pictures go to SHOT_DIR (allowance-*.png) to be looked at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('the allowance form (kinds, limit, currency, daily total, one tap) fits a phone and a desktop', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db);
  const server = await listen(db, storage(), 0, { jev: { threshold: 0.7, client: { async call() { throw new Error('unused'); } } } } as never);
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, width] of [['phone', 375], ['desktop', 1280]] as const) {
      const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret)); await page.click('form button.primary');
      await page.waitForLoadState('load');
      await page.goto(`${base}/organisation/settings`);
      const form = page.locator('form[action="/settings/allowance"]');
      expect(await form.count()).toBe(1);
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
      await form.scrollIntoViewIfNeeded();
      await form.locator('xpath=ancestor::details[1]').screenshot({ path: join(SHOTS, `allowance-${name}.png`) });
      const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 5).map((e) => `${e.tagName}.${e.className} ${e.textContent?.slice(0, 40)}`));
      expect(wide, `${name}: elements wider than the screen`).toEqual([]);
    }
  } finally { await browser.close(); server.close(); }
}, 90000);
