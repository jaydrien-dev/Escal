import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { describe, expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// WATCHING THE SCREEN, as a person does: a real browser on the chat page with the Side layout, a real helper on a real E2B machine doing a longer job, sampled five times a second. It reports what the
// picture did (shown or hidden, stream or still pictures, how many different pictures per second, whether the stage changed screens or went blank). Off unless asked:
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/screen-watch-e2e.test.ts
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY && !!process.env.OPENROUTER_API_KEY && !!findBrowser();
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

describe.skipIf(!on)('watching a live screen in a real browser', { timeout: 400_000 }, () => {
  test('the picture stays up and moves like video while a helper works on a longer job', async () => {
    const db = await appDb(), o = await org(db);
    delete process.env.OAUTH_REDIRECT_BASE_URL;
    const server = await listen(db, storage(), 0);
    const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
      await page.goto(`${base}/chat`);
      await page.fill('textarea[name=text]', 'research agent please go to https://quotes.toscrape.com and list the author of every quote on the first 4 pages, one page at a time');
      await page.click('form[action="/chat/start"] button.primary'); await page.waitForURL(/\/chat\/t\//);
      await page.click('[data-layout=side]');
      // sample the stage five times a second
      await page.evaluate(() => {
        const w = window as unknown as { __log: unknown[]; __stop: boolean };
        w.__log = []; w.__stop = false;
        // the live canvas when the machine has a live link, else the image
        const img = () => { const cv = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return (cv && !cv.hidden && cv.width > 0 ? cv : document.querySelector('.screen-stage .screen-pic')) as HTMLImageElement | HTMLCanvasElement | null; };
        const wid = (e: HTMLImageElement | HTMLCanvasElement | null) => (e instanceof HTMLCanvasElement ? e.width : e?.naturalWidth ?? 0);
        const c = document.createElement('canvas'); c.width = 48; c.height = 30; const x = c.getContext('2d', { willReadFrequently: true })!;
        const t0 = performance.now(); let lastSig = '';
        const tick = () => {
          if (w.__stop) return;
          const i = img(), r = document.querySelector('.screen-stage .screen-state')?.textContent ?? '';
          let sig = '', ok = false, blankPic = false;
          if (i && !i.hidden && wid(i) > 0) { try { x.drawImage(i, 0, 0, 48, 30); const d = x.getImageData(0, 0, 48, 30).data; let h = 0, ink = 0; for (let k = 0; k < d.length; k += 4) { h = (h * 31 + d[k] + d[k + 1] * 3 + d[k + 2] * 7) | 0; if (d[k] < 235 || d[k + 1] < 235 || d[k + 2] < 235) ink++; } sig = String(h); ok = true; blankPic = ink < 12; } catch { /* a stream that cannot be read */ } }
          w.__log.push({ t: Math.round(performance.now() - t0), shown: !!i && !i.hidden && wid(i) > 0, stream: i instanceof HTMLCanvasElement ? 2 : i?.getAttribute('data-stream') ? 1 : 0, id: document.querySelector('.screen-stage .screen')?.getAttribute('data-id')?.slice(0, 4) ?? '', tabs: document.querySelectorAll('.screen-tab').length, sig: ok ? sig : '', blankPic, changed: ok && sig !== lastSig, state: r.slice(0, 40), cur: !document.querySelector('.screen-stage .screen-cursor')?.hasAttribute('hidden'), cap: (document.querySelector('.screen-stage .screen-cap')?.textContent ?? '').slice(0, 60), home: !document.querySelector('.screen-home')?.hasAttribute('hidden'), tab: (document.querySelector('.screen-tab.on')?.textContent ?? '').slice(0, 24), nat: wid(i), ihid: !!i?.hidden });
          lastSig = sig || lastSig;
          setTimeout(tick, 200);
        };
        tick();
      });
      // wait for the job to end (its answer appears in the chat) or 3 minutes
      for (let i = 0; i < 90; i++) { if (/Finished\./.test(await page.locator('.chat-inner').innerText().catch(() => ''))) break; await sleep(2000); }
      await sleep(1500);
      const log = await page.evaluate(() => { const w = window as unknown as { __log: { t: number; shown: boolean; stream: number; id: string; tabs: number; changed: boolean; blankPic: boolean; state: string; cur: boolean; cap: string; home: boolean; tab: string; nat: number; ihid: boolean }[]; __stop: boolean }; w.__stop = true; return w.__log; });
      const shownRows = log.filter((r) => r.shown);
      // runs of shown / not shown, and screens seen
      const runs: string[] = []; let cur = '', n = 0, start = 0;
      for (const r of log) { const k = r.shown ? `SHOWN(${r.stream === 2 ? 'live' : r.stream ? 'stream' : 'stills'},${r.id})` : `blank(${r.state || 'no text'}|home=${r.home}|tab=${r.tab}|nat=${r.nat}|imgHidden=${r.ihid})`; if (k !== cur) { if (cur) runs.push(`${(start / 1000).toFixed(1)}s-${(r.t / 1000).toFixed(1)}s ${cur} x${n}`); cur = k; n = 0; start = r.t; } n++; }
      runs.push(`${(start / 1000).toFixed(1)}s- ${cur} x${n}`);
      console.log('TIMELINE:\n' + runs.join('\n'));
      const seconds = shownRows.length ? (shownRows.at(-1)!.t - shownRows[0].t) / 1000 : 0;
      const changes = shownRows.filter((r) => r.changed).length;
      console.log(`BLANK-LOOKING pictures: ${shownRows.filter((r) => r.blankPic).length} of ${shownRows.length} shown samples`);
      console.log(`cursor visible in ${shownRows.filter((r) => r.cur).length} of ${shownRows.length} shown samples; captions seen: ${JSON.stringify([...new Set(log.map((r) => r.cap).filter(Boolean))].slice(0, 8))}`);
      console.log(`shown ${shownRows.length} of ${log.length} samples; ${seconds.toFixed(1)} s on screen; ${changes} different pictures (${seconds ? (changes / seconds).toFixed(1) : 0} per second at a 5 Hz sample); screens seen: ${[...new Set(shownRows.map((r) => r.id))].join(', ')}; most tabs: ${Math.max(0, ...log.map((r) => r.tabs))}`);
      expect(shownRows.length, 'the picture was shown').toBeGreaterThan(5);
    } finally { await browser.close(); server.close(); }
  });
});
