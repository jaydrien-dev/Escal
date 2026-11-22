import { describe, expect, test } from 'vitest';
import { RemoteComputer } from '../evals/portal/remote.ts';
import { ensureSnapshot, warmSnapshot } from '../portals/snapshot.ts';

// A REAL E2B machine started from the snapshot of a booted browser, off unless asked (a little sandbox time, no model):
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/snapshot-e2e.test.ts
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY;
const MARK = Buffer.from('--frame\r\n');

describe.skipIf(!on)('a machine from the snapshot of a booted browser', { timeout: 300_000 }, () => {
  test('starts in about a second with Chrome open, is given a fresh token, opens a site, streams, and the first token no longer works', async () => {
    const snap = warmSnapshot() ?? await ensureSnapshot();
    expect(snap, 'a current snapshot exists or could be made').toBeTruthy();
    const t0 = Date.now();
    const c = await RemoteComputer.fromSnapshot(snap!);
    const up = Date.now() - t0;
    try {
      const t1 = Date.now();
      await c.navigate({ url: 'https://quotes.toscrape.com/', extraOrigins: [] }, { username: '', password: '' });
      const nav = Date.now() - t1;
      console.log(`FROM SNAPSHOT: machine up and re-keyed in ${(up / 1000).toFixed(1)} s ${JSON.stringify(c.timings)}; site open in ${(nav / 1000).toFixed(1)} s; total ${((up + nav) / 1000).toFixed(1)} s`);
      expect(up + nav, 'a start is seconds, not tens of seconds').toBeLessThan(20_000);
      const shot = await c.screenshot();
      expect([shot.width, shot.height]).toEqual([1280, 800]); expect(shot.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
      const snapNow = await c.snapshot(); expect(snapNow.text).toContain('Quotes to Scrape');
      // the token the snapshot carried does not open this machine any more
      const old = await fetch(`${c.base}/state`, { headers: { ...c.headers(false), 'x-token': snap!.token } });
      expect(old.status, 'the first token is refused').toBe(401);
      expect((await fetch(`${c.base}/state`, { headers: c.headers() })).status).toBe(200);
      // it streams (ffmpeg starts again after the resume) and the one-site rules are the new site's
      const ac = new AbortController(); const res = await c.stream(ac.signal); const chunks: Buffer[] = [];
      const stop = setTimeout(() => ac.abort(), 3_000);
      try { const r = res.body!.getReader(); for (;;) { const { value, done } = await r.read(); if (done) break; chunks.push(Buffer.from(value)); } } catch { /* the end of the look */ }
      clearTimeout(stop);
      const all = Buffer.concat(chunks); let n = 0; for (let i = all.indexOf(MARK); i >= 0; i = all.indexOf(MARK, i + MARK.length)) n++;
      console.log('frames in 3 s from a snapshot-started machine:', n); expect(n).toBeGreaterThan(20);
      // What matters is what the screen SHOWS, not that frames arrive (a frozen screen still sends 30 a second): the last picture must be the page, which is much bigger than a blank window (32000 or 12000 bytes).
      await new Promise((ok) => setTimeout(ok, 2500));
      const ac2 = new AbortController(); const res2 = await c.stream(ac2.signal); const more: Buffer[] = []; const stop2 = setTimeout(() => ac2.abort(), 1500);
      try { const r2 = res2.body!.getReader(); for (;;) { const { value, done } = await r2.read(); if (done) break; more.push(Buffer.from(value)); } } catch { /* the end of the look */ }
      clearTimeout(stop2);
      const buf = Buffer.concat(more); let lastSize = 0; for (let i = buf.indexOf(Buffer.from([0xff, 0xd8])); i >= 0;) { const j = buf.indexOf(Buffer.from([0xff, 0xd9]), i); if (j < 0) break; lastSize = j + 2 - i; i = buf.indexOf(Buffer.from([0xff, 0xd8]), j); }
      console.log('size of the last picture of the screen:', lastSize, 'bytes (a blank window is 12000 to 32000)'); expect(lastSize, 'the screen shows the page, not a blank window').toBeGreaterThan(50_000);
      await c.navigate({ url: 'https://books.toscrape.com/', extraOrigins: [] }, { username: '', password: '' }); // and it can go to another site
      expect((await c.snapshot()).text).toContain('Books to Scrape');
    } finally { await c.kill(); }
  });
});
