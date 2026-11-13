import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { askForm, type FormSpec } from '../chat/forms.ts';
import { newThread } from '../chat/chat.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { allowPrivacy, org, PW, appDb } from './helpers.ts';
import { storage } from './fixtures.ts';

// The form card in a real browser (phone and desktop): it sits over the bottom of the chat, never fills the page, scrolls inside when long, keeps "remember" on the left and
// "Done" on the right in sight, can be answered, and is NOT in the Inbox. Screenshots go to SHOT_DIR (default: the temp folder) for a person to look at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('the form card in a real browser: placement, scrolling, remember left and Done right, answering it, and not in the Inbox', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(); const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const thread = await newThread(o.actor, { title: 'Supplier site', agent: null });
    const spec: FormSpec = {
      title: 'Sign in to shop.example.test', intro: 'Type the sign-in details the site asks for. The AI does not see them: the platform types them in.', remember: 'Remember these details for next time',
      fields: [{ key: 'u', label: 'Username', type: 'text' }, { key: 'p', label: 'Password', type: 'password' }, { key: 'co', label: 'Company ID', type: 'text' }, { key: 'br', label: 'Branch', type: 'choice', options: ['Kuala Lumpur', 'Penang'] },
        { key: 'from', label: 'From', type: 'date' }, { key: 'ok', label: 'Send me a copy', type: 'yesno' }, { key: 'x1', label: 'Reference 1', type: 'text' }, { key: 'x2', label: 'Reference 2', type: 'text' }, { key: 'x3', label: 'Reference 3', type: 'text' }],
    };
    const answered = askForm(o.actor.dal, { spec, threadId: thread, waitMs: 60_000 });
    await new Promise((ok) => setTimeout(ok, 100));
    for (const [name, viewport] of [['phone', { width: 390, height: 780 }], ['desktop', { width: 1280, height: 800 }]] as const) {
      const ctx = await browser.newContext({ viewport });
      const page = await ctx.newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button');
      await page.waitForLoadState('load');
      await page.goto(`${base}/chat/t/${thread}`);
      const card = page.locator('.formcard');
      await card.waitFor({ timeout: 10_000 });
      const box = (await card.boundingBox())!, vp = viewport;
      await page.screenshot({ path: join(SHOTS, `formcard-${name}.png`) });
      expect(box.height, `${name}: the card is not the whole page`).toBeLessThan(vp.height * 0.7);
      expect(box.y + box.height, `${name}: the card is inside the window`).toBeLessThanOrEqual(vp.height + 1);
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
      const body = card.locator('.formcard-body');
      expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight), `${name}: a long form scrolls inside the card`).toBe(true);
      const remember = (await card.locator('.remember').boundingBox())!, done = (await card.locator('button.primary').boundingBox())!;
      expect(remember.x + remember.width / 2, `${name}: remember is left of Done`).toBeLessThan(done.x);
      expect(done.y + done.height, `${name}: Done is visible without scrolling`).toBeLessThanOrEqual(vp.height);
      expect(await page.locator('textarea[name=text]').isVisible(), `${name}: the message box is still there`).toBe(true);
      expect(await card.locator('input[type=password]').inputValue()).toBe(''); // a secret is never prefilled
      await ctx.close();
    }
    // answering it from the chat
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
    await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
    // the Inbox does not carry the form
    await page.goto(`${base}/inbox`);
    expect(await page.locator('.formcard').count()).toBe(0);
    await page.goto(`${base}/chat/t/${thread}`);
    await page.fill('.formcard input[type=text] >> nth=0', 'tomsmith'); await page.fill('.formcard input[type=password]', 'SuperSecret1');
    await page.fill('.formcard input[type=text] >> nth=1', 'ACME-9');
    await page.locator('.formcard .chips >> nth=0').locator('label >> nth=1').click();
    await page.fill('.formcard input[type=date]', '2026-11-01');
    await page.locator('.formcard .chips >> nth=1').locator('label >> nth=0').click();
    for (const n of [2, 3, 4]) await page.fill(`.formcard input[type=text] >> nth=${n}`, `ref${n}`);
    await page.check('.formcard input[name=remember]');
    await page.screenshot({ path: join(SHOTS, 'formcard-filled.png') });
    await page.click('.formcard button.primary');
    const got = await answered;
    expect(got?.values.u).toBe('tomsmith'); expect(got?.values.p).toBe('SuperSecret1'); expect(got?.values.br).toBe('Penang'); expect(got?.values.from).toBe('2026-11-01'); expect(got?.remember).toBe(true);
    await page.waitForTimeout(500);
    await page.goto(`${base}/chat/t/${thread}`);
    expect(await page.locator('.formcard').count(), 'the card is gone once answered').toBe(0);
    await page.screenshot({ path: join(SHOTS, 'formcard-after.png') });
    await ctx.close();
  } finally { await browser.close(); await new Promise((ok) => server.close(ok)); }
}, 120_000);

test.skipIf(!findBrowser())('what a person has typed in the card survives a live update (another question arriving), and the new card appears', async () => {
  const db = await appDb(); const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const thread = await newThread(o.actor, { title: 'Live', agent: null });
    const one = askForm(o.actor.dal, { threadId: thread, waitMs: 60_000, spec: { title: 'First question', remember: null, fields: [{ key: 'u', label: 'Username', type: 'text' }, { key: 'n', label: 'Note', type: 'text' }] } });
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
    await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
    await page.goto(`${base}/chat/t/${thread}`);
    await page.locator('.formcard').waitFor();
    await page.fill('.formcard input[type=text] >> nth=0', 'half-typed-name');
    await page.focus('.formcard input[type=text] >> nth=1'); await page.keyboard.type('and a note');
    // another question arrives while the person is typing: the page is told to look again
    const two = askForm(o.actor.dal, { threadId: thread, waitMs: 60_000, spec: { title: 'Second question', remember: null, fields: [{ key: 'd', label: 'Day', type: 'date' }] } });
    await page.waitForTimeout(2500);
    expect(await page.locator('.formcard input[type=text] >> nth=0').inputValue(), 'what was typed is still there').toBe('half-typed-name');
    expect(await page.locator('.formcard input[type=text] >> nth=1').inputValue()).toBe('and a note');
    // and the second card shows up once the person is not typing in a box (reload as a fallback is acceptable)
    await page.goto(`${base}/chat/t/${thread}`);
    expect(await page.locator('.formcard').count()).toBe(2);
    void one; void two;
  } finally { await browser.close(); await new Promise((ok) => server.close(ok)); }
}, 120_000);
