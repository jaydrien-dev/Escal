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
import { addMember, appDb, org, PW } from './helpers.ts';

// The tab bar on a phone and the hand-over section, in a real browser. Pictures go to SHOT_DIR (s29-*.png) to be looked at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('phone tab bar keeps every tab on one row without breaking words; the hand-over section shows when there is a second admin', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db);
  await addMember(db, o.actor, 'b@x.test', 'admin');
  const server = await listen(db, storage(), 0, { jev: { threshold: 0.7, client: { async call() { throw new Error('unused'); } } } } as never);
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = await (await browser.newContext({ viewport: { width: 375, height: 800 } })).newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret)); await page.click('form button.primary');
    await page.waitForLoadState('load');
    await page.goto(`${base}/inbox`);
    await page.screenshot({ path: join(SHOTS, 's29-phone-inbox.png') });
    // every tab label is on one line (no word broken letter by letter) and the bar does not scroll sideways
    const tabs = await page.$$eval('nav.tabs a', (as) => as.map((a) => { const r = a.getBoundingClientRect(); return { text: a.textContent, h: r.height, w: r.width }; }));
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    const lineHeights = tabs.map((x) => x.h);
    expect(Math.max(...lineHeights) - Math.min(...lineHeights)).toBeLessThan(4); // all tabs the same height: none wrapped into extra lines
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.goto(`${base}/organisation/settings`);
    await page.screenshot({ path: join(SHOTS, 's29-phone-org-settings.png'), fullPage: true });
    expect(await page.content()).toContain('action="/settings/handover"');
  } finally { await browser.close(); server.close(); }
}, 60000);
