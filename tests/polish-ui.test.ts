import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { chatPage, type ChatView } from '../web/tab-pages.ts';
import { inboxPage } from '../web/pages.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// The calm extras in a real browser (founder, 15 Nov 2026): small thumbnails, two small icons that open only when pressed, four small views, a folded list of suggested jobs, an empty place with one
// button. Screenshots go to SHOT_DIR (polish-*.png) so a person can look at them.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');
const C = { lang: 'en', path: '/' } as never;

test.skipIf(!findBrowser())('the extras are small, open only when asked, and fit a phone', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db), a = o.actor;
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  delete process.env.OAUTH_REDIRECT_BASE_URL;
  process.env.SUPPORT_EMAIL = 'help@example.test';
  for (let i = 0; i < 3; i++) await a.dal.insert('loop_alerts', { id: crypto.randomUUID(), loop: 'unanswered_mail', agent: 'sales', key: `k${i}`, summary: `Client ${i + 1} wrote and has had no reply`, reason: 'Their last email is unanswered.', source: 'mailbox_message:1', urgent: i === 0 });
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, size] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 780 }]] as const) {
      const page = await (await browser.newContext({ viewport: size })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');

      // The top bar: a search bar that is always there, a bell whose popup opens on press, "View all" stretching the list down the right edge, and the account.
      await page.goto(`${base}/inbox`);
      expect(await page.locator('form.topsearch input').isVisible()).toBe(true);
      await page.fill('form.topsearch input', 'no reply');
      expect(await page.locator('.npop').isVisible()).toBe(false);
      await page.click('details.notif summary');
      expect(await page.locator('.npop').isVisible()).toBe(true);
      await page.screenshot({ path: join(SHOTS, `polish-${name}-search.png`) });
      if (await page.locator('.npop .nall').count()) { // something waits: View all opens the list down the right edge, Close puts the popup back
        await page.click('.npop .nall');
        expect(await page.locator('.ndrawer').isVisible()).toBe(true);
        await page.click('.ndrawer .nrow summary'); // a line opens to the same buttons the Inbox had
        expect(await page.locator('.ndrawer .nact').first().isVisible()).toBe(true);
        await page.screenshot({ path: join(SHOTS, `polish-${name}-notifications.png`) });
        await page.click('.ndrawer .nhead label');
      }
      await page.click('details.notif summary'); // closes again

      // Search results
      await page.goto(`${base}/search?q=Look+into`);
      await page.screenshot({ path: join(SHOTS, `polish-${name}-results.png`) });

      // A waiting preview and Today's plan, drawn from the page functions (they need a client with a quote to appear on their own).
      const inbox = inboxPage(C, [], undefined, { memory: [], offer: false, plan: [
        { approvalId: crypto.randomUUID(), threadId: crypto.randomUUID(), client: 'Ann Lee', summary: 'Quote for 500 of item-one at 12.00 each', outward: true, preview: 'Quote QUO-2026-0001\n500 x item-one @ 12.00\nTotal 6,000.00 MYR\nValid 14 days' },
        { approvalId: crypto.randomUUID(), threadId: crypto.randomUUID(), client: 'Bo Tan', summary: 'Payment reminder for invoice 12', outward: false, preview: 'Hello Bo,\nA friendly reminder that invoice 12 is due.' }] });
      await page.setContent(inbox);
      const th = (await page.locator('.thumb').first().boundingBox())!;
      expect(th.width).toBeLessThan(48); expect(th.height).toBeLessThan(60);
      await page.screenshot({ path: join(SHOTS, `polish-${name}-plan.png`) });
      const view: ChatView = { mode: 'session', hasMore: false, voice: false, sessions: [], current: { id: crypto.randomUUID(), title: 'Ann Lee', sends: true, client: undefined },
        messages: [{ role: 'agent', agent: 'sales', label: null, content: 'Quote QUO-2026-0001 for Ann Lee\n500 x item-one @ 12.00 = 6,000.00 MYR', waiting: crypto.randomUUID() }] };
      await page.setContent(chatPage(C, view));
      expect(await page.locator('.consq .tag').textContent()).toBe('Not sent yet');
      await page.screenshot({ path: join(SHOTS, `polish-${name}-chat.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll').toBe(true);
    }
  } finally { delete process.env.SUPPORT_EMAIL; await browser.close(); server.close(); }
}, 120_000);
