import { mkdirSync, mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { makeDiagram, makeDocument } from '../artifacts/artifacts.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// The Artifacts page in a real browser: pictures load (the page's security rules allow its own files), the list filters, a detail page offers every format, and it fits a phone. Screenshots: SHOT_DIR (artifacts-*.png).
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('the Artifacts page: cards with pictures, filters, a detail page with downloads, and a phone fits', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db), a = o.actor, st = { root: mkdtempSync(join(tmpdir(), 'escal-artui-')) };
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: {} }; } } });
  const d = await makeDiagram(a, st, { madeBy: 'agent:admin', title: 'How a client comes in', mermaid: 'flowchart LR\n  A[Client writes in] --> B{Known client?}\n  B -- yes --> C[Join their chat]\n  B -- no --> D[Open a new client]\n  C --> E[Team plans the work]\n  D --> E', formats: ['png', 'svg', 'pdf', 'docx'], summary: 'What happens when a client writes in.' });
  await makeDocument(a, st, { madeBy: 'agent:marketing', title: 'Welcome note', markdown: '# Welcome\n\nThanks for getting in touch.\n\n- one\n- two\n', formats: ['docx', 'pdf', 'html', 'md'] });
  const server = await listen(db, st, 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, size] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 780 }]] as const) {
      const page = await (await browser.newContext({ viewport: size })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
      const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name}: no sideways scroll`).toBe(true);

      await page.goto(`${base}/artifacts`);
      expect(await page.locator('li.art').count()).toBe(2);
      await page.waitForFunction(() => [...document.querySelectorAll('.art-thumb img')].every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)); // the picture really loads
      expect(await page.locator('main').textContent()).toContain(d.code!);
      await page.screenshot({ path: join(SHOTS, `artifacts-${name}-list.png`) });
      await noSideScroll();

      await page.goto(`${base}/artifacts?kind=document`);
      expect(await page.locator('li.art').count()).toBe(1);
      expect(await page.locator('li.art').textContent()).toContain('Welcome note');
      await page.goto(`${base}/artifacts?q=${d.code}`);
      expect(await page.locator('li.art').count()).toBe(1); // found by its code

      await page.goto(`${base}/artifacts/${d.id}`);
      await page.waitForFunction(() => { const i = document.querySelector('.art-big img') as HTMLImageElement | null; return !!i && i.complete && i.naturalWidth > 600; });
      expect(await page.locator('a.btn[href$="/file/pdf"]').count()).toBe(1);
      expect(await page.locator('a.btn[href$="/file/docx"]').count()).toBe(1);
      expect(await page.locator('main').textContent()).toContain(`artifact:${d.code}`); // how to refer to it
      await page.screenshot({ path: join(SHOTS, `artifacts-${name}-detail.png`) });
      await noSideScroll();

      const png = await page.request.get(`${base}/artifacts/${d.id}/file/png`);
      expect(png.headers()['content-type']).toBe('image/png');
      expect(png.headers()['content-disposition']).toContain('inline');
      expect(png.headers()['content-security-policy']).toBe('sandbox');
      expect((await page.request.get(`${base}/artifacts/${d.id}/file/docx`)).headers()['content-disposition']).toContain('attachment');
      expect((await page.request.get(`${base}/artifacts/${d.id}/file/xlsx`)).status()).toBeGreaterThanOrEqual(400); // only what exists
    }
  } finally { await browser.close(); server.close(); }
}, 120_000);
