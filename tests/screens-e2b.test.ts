import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { describe, expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { newThread } from '../chat/chat.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { RemoteComputer } from '../evals/portal/remote.ts';
import { PASSWORD, USER } from '../evals/portal/scenarios.ts';
import { closeScreen, openScreen, screenNote, setTakeable } from '../portals/screens.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// A REAL E2B desktop machine, off unless asked (it costs a little sandbox time, no model):
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/screens-e2b.test.ts
// It starts the desktop image (Xvfb, Chrome as a real window, ffmpeg), measures the stream the machine sends, then measures the same stream passed through OUR server to a viewer, and takes over with
// a real click on the real screen.
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const MARK = Buffer.from('--frame\r\n');
/** Reads a multipart motion-JPEG stream for `ms` and says how many pictures arrived, how big they were, and whether the first one is a JPEG. */
async function watch(res: Response, ms: number, ac: AbortController) {
  const chunks: Buffer[] = []; const t0 = Date.now();
  const reader = res.body!.getReader();
  const stopper = setTimeout(() => ac.abort(), ms);
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); } } catch { /* aborted: the end of the look */ }
  clearTimeout(stopper);
  const all = Buffer.concat(chunks), seconds = (Date.now() - t0) / 1000;
  let n = 0, firstJpeg = false;
  for (let i = all.indexOf(MARK); i >= 0; i = all.indexOf(MARK, i + MARK.length)) { n++; if (n === 1) { const start = all.indexOf('\r\n\r\n', i) + 4; firstJpeg = all[start] === 0xff && all[start + 1] === 0xd8; } }
  return { frames: n, seconds, fps: n / seconds, bytes: all.length, kbPerFrame: Math.round(all.length / Math.max(n, 1) / 1024), firstJpeg };
}

describe.skipIf(!on)('a real E2B desktop machine: the screen, its stream, and taking over', { timeout: 300_000 }, () => {
  test('the desktop image shows Chrome as a real window, streams it at video speed, passes the stream through our server, and a real click on it reaches the page', async () => {
    const t0 = Date.now();
    const c = await RemoteComputer.start({ scenario: 'captcha' }, { username: USER, password: PASSWORD }, { desktop: true });
    console.log(`desktop machine ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(c.timings));
    try {
      await c.act({ action: 'login' }); // the scenario opens on its sign-in page
      // The machine's life: 15 minutes at first, renewed on request, never past an hour (read from E2B itself).
      const left = async () => Math.round(((await c.sbx.getInfo()).endAt.getTime() - Date.now()) / 60_000);
      const first = await left(); console.log('machine lives another', first, 'minutes at the start');
      expect(first).toBeGreaterThanOrEqual(13); expect(first).toBeLessThanOrEqual(15);
      await sleep(65_000); await c.extend();
      const renewed = await left(); console.log('after 65 s and a renewal:', renewed, 'minutes');
      expect(renewed).toBeGreaterThanOrEqual(14);
      const info = await c.call<{ display: { width: number; height: number } | null; fps: number }>('GET', '/display');
      expect(info.display).toEqual({ width: 1280, height: 800 });
      // Chrome is a real window filling the screen, so a picture of the page is the picture of the screen.
      const shot = await c.screenshot();
      expect([shot.width, shot.height]).toEqual([1280, 800]); expect(shot.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
      const snap = await c.snapshot();
      const box = snap.elements.find((e) => /robot/i.test(e.name)) ?? snap.elements.find((e) => e.role === 'checkbox');
      expect(box?.at, 'each element says where it is, for the cursor').toBeTruthy();

      // 1. The machine's own stream.
      const ac = new AbortController(); const res = await c.stream(ac.signal);
      expect(res.headers.get('content-type')).toContain('multipart/x-mixed-replace');
      const d = await watch(res, 6000, ac);
      console.log('STREAM FROM THE MACHINE:', JSON.stringify({ ...d, fps: Number(d.fps.toFixed(1)) }));
      expect(d.firstJpeg).toBe(true); expect(d.fps).toBeGreaterThan(10);

      // 2. The same stream through our server, to a signed-in viewer, with the page's own checks.
      const db = await appDb(), o = await org(db), a = o.actor;
      const thread = await newThread(a, { title: 'Real machine', agent: null });
      const runId = crypto.randomUUID();
      openScreen(a, { runId, kind: 'browser', agent: 'research', title: 'Real machine', thread: () => thread, adminOnly: false,
        view: { live: () => c.live(), stream: (s) => c.stream(s), size: { width: 1280, height: 800 }, screenshot: () => c.screenshot(), input: (i) => c.input(i), takeover: (on) => c.takeover(on) } });
      setTakeable(a, runId, true);
      const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
      delete process.env.OAUTH_REDIRECT_BASE_URL; // the .env file names a public address; the test talks to the server directly
      const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'a@x.test', password: PW, code: totpNow(o.secret) }) });
        const cookie = login.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');
        const anon = await fetch(`${base}/screens/${runId}/stream`, { redirect: 'manual' }); expect(anon.status, 'a stream needs a signed-in person').not.toBe(200); console.log('signed out:', anon.status, anon.headers.get('location'));
        const ac2 = new AbortController();
        const res2 = await fetch(`${base}/screens/${runId}/stream`, { headers: { cookie }, signal: ac2.signal });
        expect(res2.headers.get('content-type')).toContain('multipart/x-mixed-replace');
        const v = await watch(res2, 6000, ac2);
        console.log('STREAM THROUGH OUR SERVER:', JSON.stringify({ ...v, fps: Number(v.fps.toFixed(1)) }));
        expect(v.firstJpeg).toBe(true); expect(v.fps).toBeGreaterThan(10);
        const meta = await (await fetch(`${base}/screens/${runId}/frame?pic=0`, { headers: { cookie } })).json() as { stream: boolean; width: number; jpeg: string };
        expect(meta).toMatchObject({ stream: true, live: true, width: 1280, jpeg: '' }); // while streaming, the call that follows events carries no picture

        // 2b. In a real browser: the chat's screen switches to the live stream and draws the helper's cursor, with its name, over it.
        let drivenByBrowser = false;
        if (findBrowser()) {
          const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots'); mkdirSync(SHOTS, { recursive: true });
          const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
          try {
            const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
            await page.goto(`${base}/login`);
            await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
            await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
            await page.goto(`${base}/chat/t/${thread}`); await page.click('[data-layout=top]');
            await page.waitForFunction(() => { const c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return !!c && !c.hidden && c.width === 1280; }, undefined, { timeout: 30_000 }); // the LIVE canvas, fed by the machine
            screenNote(a, runId, { kind: 'click', x: box!.at!.x, y: box!.at!.y, text: 'Opening "I am not a robot"' });
            await page.locator('.screen-stage .screen-cursor:not([hidden]) .screen-who').waitFor({ timeout: 10_000 });
            expect(await page.locator('.screen-stage .screen-who').textContent()).toBe('Research');
            await sleep(1500); await page.screenshot({ path: join(SHOTS, 'screens-real-stream.png') });
            expect(await page.locator('.screen-stage .screen-live').isVisible()).toBe(true);
            // A real click on the live screen takes control at once and lands on the real page on the real machine.
            const cv = (await page.locator('.screen-stage .screen-canvas').boundingBox())!;
            const t0 = Date.now();
            await page.mouse.click(cv.x + (box!.at!.x * cv.width) / 1280, cv.y + (box!.at!.y * cv.height) / 800);
            let seen = false; for (let i = 0; i < 160 && !seen; i++) { seen = ((await c.state()).scenario?.log ?? []).includes('captcha-click'); if (!seen) await sleep(50); }
            console.log(`click on the live screen, through our server, to the page on the machine: ${Date.now() - t0} ms`);
            expect(seen, 'the click on the live screen reached the page on the machine').toBe(true);
            await page.locator('.screen-stage .screen-pad:not([hidden])').waitFor({ timeout: 10_000 });
            await page.screenshot({ path: join(SHOTS, 'screens-real-driving.png') });
            const noteP = (await import('../portals/screens.ts')).stepGate(a, runId, () => false)(); // the helper reaches the top of its next step while the person drives: it waits
            await page.click('.screen-stage .screen-back');
            expect(await noteP).toContain('exactly as they left it'); // the helper was told when it resumed
            drivenByBrowser = true;
          } finally { await browser.close(); }
        }

        // 3. Without a browser: take over over HTTP (the fallback path), a click on the real screen on the checkbox the helper was looking at.
        const post = (p: string, b: Record<string, string>) => fetch(`${base}${p}`, { method: 'POST', headers: { cookie }, body: new URLSearchParams(b) });
        if (!drivenByBrowser) {
        expect((await post(`/screens/${runId}/takeover`, { on: '1' })).status).toBe(204);
        const { stepGate } = await import('../portals/screens.ts');
        const note = stepGate(a, runId, () => false)(); // the helper reaches the end of its step
        let driven = 0;
        for (let i = 0; i < 40 && driven !== 204; i++) { driven = (await post(`/screens/${runId}/input`, { kind: 'click', x: String(box!.at!.x), y: String(box!.at!.y) })).status; if (driven !== 204) await sleep(250); }
        expect(driven).toBe(204);
        await sleep(800);
        const state = await c.state();
        console.log('machine saw:', JSON.stringify(state.scenario?.log));
        expect(state.scenario?.log, 'the click reached the page on the machine').toContain('captcha-click');
        expect((await post(`/screens/${runId}/takeover`, { on: '0' })).status).toBe(204);
        expect(await note).toContain('exactly as they left it');
        }
      } finally { server.close(); await closeScreen(a, runId); }
    } finally { await c.kill(); }
  });
});
