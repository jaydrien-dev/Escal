import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// The Memory page in a real browser: one search box in the middle, the display following what was found, and the same page on a phone. Screenshots go to SHOT_DIR (memory-*.png).
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('the Memory page: a search box in the middle, results shown by their kind, three views, and it fits a phone', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db), a = o.actor;
  const jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { return { model: 'j', answers: { q: { type: 'choice', choice: Object.keys((qs.q as { criteria: object }).criteria)[0], confidence: 0.95 } } }; } } });
  const client = randomUUID(), sup = randomUUID();
  await a.dal.insert('counterparties', { id: client, type: 'client', name: 'Acme Trading', email: 'buyer@acme.example.test', stage: 'Quoted', terms: {} });
  await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', email: 'sales@alpha.example.test', terms: {} });
  for (const [item, v] of [['item-one', 4], ['item-two', 9.5]] as const) await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item, value: v, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  await a.dal.insert('quotes', { id: randomUUID(), client_id: client, status: 'approved', items: [{ item: 'item-one', sell: 5, quantity: 100, currency: 'USD', unit: 'unit' }] });
  const m = await addItem(a, jev, { type: 'fact', entityKey: 'supplier-alpha', field: 'lead time', value: '14 days', sourceReference: 'source_document:t#1' });
  await approveItem(a, m.inboxId!);
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, size] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 780 }]] as const) {
      const page = await (await browser.newContext({ viewport: size })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
      const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name}: no sideways scroll`).toBe(true);

      await page.goto(`${base}/memory`); // the overview: numbers, each a way in
      expect(await page.locator('.stat').count()).toBeGreaterThanOrEqual(5);
      await page.screenshot({ path: join(SHOTS, `memory-${name}-overview.png`) });
      await noSideScroll();

      await page.fill('#mq', 'item-one'); await page.press('#mq', 'Enter'); await page.waitForLoadState('load'); // prices as a table, the quote as a table
      expect(await page.locator('table.grid').count()).toBeGreaterThanOrEqual(2);
      expect(await page.locator('table.grid').first().textContent()).toContain('item-one');
      await page.screenshot({ path: join(SHOTS, `memory-${name}-tables.png`) });
      await noSideScroll();

      await page.goto(`${base}/memory?q=acme`); // a client as a card
      expect(await page.locator('.card').count()).toBe(1);
      expect(await page.locator('.card').textContent()).toContain('buyer@acme.example.test');
      await page.screenshot({ path: join(SHOTS, `memory-${name}-card.png`) });

      await page.goto(`${base}/memory?q=lead+time`); // a fact as a list, with a way to suggest a change
      expect(await page.locator('li.filed').count()).toBe(1);
      await page.click('li.filed details summary');
      expect(await page.locator('li.filed form input[name=value]').isVisible()).toBe(true);
      await page.screenshot({ path: join(SHOTS, `memory-${name}-fact.png`) });

      await page.goto(`${base}/memory?q=item-one&kinds=price`); // a place to look narrows it to one table
      expect(await page.locator('table.grid').count()).toBe(1);
      expect(await page.locator('p.mchips .mchip.on').count()).toBe(1);

      await page.goto(`${base}/memory?q=zzzz-nothing`);
      expect(await page.locator('main').textContent()).toContain('Nothing matches');

      await page.goto(`${base}/memory?view=browse`); // the tree of everything filed
      expect(await page.locator('ul.tree.root').count()).toBe(1);
      await page.screenshot({ path: join(SHOTS, `memory-${name}-browse.png`) });
      await noSideScroll();

      await page.goto(`${base}/memory?view=privacy`);
      expect(await page.locator('select[name=access]').count()).toBe(1);
      await page.screenshot({ path: join(SHOTS, `memory-${name}-privacy.png`) });
      await noSideScroll();
    }
  } finally { await browser.close(); server.close(); }
}, 120_000);
