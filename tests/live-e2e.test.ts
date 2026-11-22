import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { RemoteComputer } from '../evals/portal/remote.ts';
import { ensureSnapshot, warmSnapshot } from '../portals/snapshot.ts';

// THE LIVE SCREEN ON A REAL MACHINE (founder, 16 Nov 2026: "an actual live screen, so taking over is smooth and fast"), off unless asked:
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/live-e2e.test.ts
// It measures what a person feels: how many pictures arrive a second, and how long it takes from sending a scroll, a click or a key to the first picture that shows the result. The numbers are printed.
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex').slice(0, 8);
const stats = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return { n: s.length, min: s[0], median: s[Math.floor(s.length / 2)], max: s.at(-1)!, mean: Math.round(s.reduce((a, b) => a + b, 0) / s.length) }; };

describe.skipIf(!on)('the live screen on a real machine', { timeout: 300_000 }, () => {
  test('pictures at video speed, and scroll, click and key reach the screen in a fraction of a second', async () => {
    const snap = warmSnapshot() ?? await ensureSnapshot();
    const c = snap ? await RemoteComputer.fromSnapshot(snap) : await RemoteComputer.start({ blank: true }, { username: '', password: '' }, { desktop: true });
    const link = await c.live();
    try {
      let last = { hash: '', at: 0, size: 0 }, count = 0; const changes: { hash: string; at: number }[] = [];
      link.onFrame((jpeg) => { count++; const h = md5(jpeg); last = { hash: h, at: performance.now(), size: jpeg.length }; if (!changes.length || changes.at(-1)!.hash !== h) changes.push({ hash: h, at: last.at }); });
      await c.navigate({ url: 'https://quotes.toscrape.com/', extraOrigins: [] }, { username: '', password: '' });
      await c.snapshot(); await sleep(1500);
      // 1. pictures a second WHILE SOMETHING MOVES (a still page sends one every half second): keep scrolling for 3 seconds
      await c.takeover(true); const c0 = count, t0 = performance.now(); for (let i = 0; i < 180; i++) { link.send({ t: 'wheel', dx: 0, dy: Math.floor(i / 30) % 2 ? -25 : 25 }); await sleep(16); }
      const fps = (count - c0) / ((performance.now() - t0) / 1000);
      console.log(`LIVE LINK: ${fps.toFixed(1)} pictures a second, last picture ${last.size} bytes (a blank window is 12000 to 32000)`);
      expect(fps).toBeGreaterThan(20); expect(last.size, 'the screen shows the page').toBeGreaterThan(50_000);
      // 2. a person takes over: the machine lets their input in only after this
      // the raw round trip to the machine (a small request and its answer through E2B), so the numbers below can be read against it
      const rtt: number[] = []; for (let i = 0; i < 6; i++) { const t = performance.now(); await c.call('GET', '/display'); rtt.push(performance.now() - t); }
      console.log('ROUND TRIP to the machine (ms):', JSON.stringify(stats(rtt)));
      await c.takeover(true);
      const latency = async (send: () => void) => {
        await sleep(350); const base = last.hash, t = performance.now(); send();
        for (let i = 0; i < 400; i++) { if (last.hash !== base) return performance.now() - t; await sleep(5); }
        return NaN;
      };
      const scroll: number[] = [];
      for (let i = 0; i < 8; i++) scroll.push(await latency(() => link.send({ t: 'wheel', dx: 0, dy: i % 2 === 0 ? 400 : -400 })));
      const sc = stats(scroll.filter((x) => !Number.isNaN(x)));
      console.log('SCROLL to the first changed picture (ms):', JSON.stringify(sc), 'of', scroll.length, 'sent');
      // a click on a link that is on the page (moves, presses, releases at the link's position)
      const snapNow = await c.snapshot(), next = snapNow.elements.find((e) => /^login$/i.test(e.name) && e.at && e.at.y < 700); // a link that is in view at the top of the page
      expect(next?.at, 'the page tells where the Login link is').toBeTruthy();
      const click = await latency(() => { link.send({ t: 'move', x: next!.at!.x, y: next!.at!.y }); link.send({ t: 'down', x: next!.at!.x, y: next!.at!.y }); link.send({ t: 'up', x: next!.at!.x, y: next!.at!.y }); });
      console.log('CLICK on a link to the first changed picture (ms), including the new page loading:', Math.round(click));
      await sleep(1200);
      expect((await c.snapshot()).url, 'the click really went to the page').toMatch(/login/);
      // typing: the page has no text box, so check that keys are accepted and nothing breaks; the keys count is what we can see on the machine
      for (const k of ['h', 'i']) { link.send({ t: 'key', k, d: 'down' }); link.send({ t: 'key', k, d: 'up' }); }
      link.send({ t: 'text', s: 'hello' });
      // 3. not taken over: the machine ignores input (the second lock)
      await c.takeover(false); await sleep(300);
      const urlBefore = (await c.snapshot()).url, hashBefore = last.hash;
      link.send({ t: 'wheel', dx: 0, dy: 600 }); link.send({ t: 'down', x: 200, y: 300 }); link.send({ t: 'up', x: 200, y: 300 }); await sleep(800);
      expect((await c.snapshot()).url).toBe(urlBefore); expect(last.hash, 'handed back: input does nothing on the machine').toBe(hashBefore);
      expect(sc.median, 'a scroll shows within a second at the median').toBeLessThan(1000);
    } finally { link.close(); await c.kill(); }
  });
});
