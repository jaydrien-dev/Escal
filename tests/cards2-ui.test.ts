import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { askForm } from '../chat/forms.ts';
import { newThread } from '../chat/chat.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, USER, startScenarioSite } from '../evals/portal/scenarios.ts';
import { drive, openScreen, releaseScreen, setAway, setTakeable, takeOver } from '../portals/screens.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// The last three cards in a real browser: the drop box (a real file chosen and uploaded), the live view of a helper's browser (the picture, a click put back in, hand back), and the
// inline actions on an Inbox alert (one tap sends the instruction to the client's chat). Screenshots go to SHOT_DIR for a person to look at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('drop a file, take over a browser, act on an alert: all in a real browser', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(); const o = await org(db); const a = o.actor; const st = storage();
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, st, 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const site = await startScenarioSite();
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  const helper = await Session.open(site.url, { username: USER, password: PASSWORD }, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
    await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `cards2-${n}.png`) });
    const thread = await newThread(a, { title: 'Supplier site', agent: null });

    // 1. the drop box
    const want = askForm(a.dal, { threadId: thread, waitMs: 60_000, spec: { title: 'A file is needed: the October statement', intro: 'To check the closing balance.', remember: null, fields: [{ key: 'file', label: 'the October statement', type: 'file' }] } });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.formcard .dropzone').waitFor();
    await shot('drop');
    await page.setInputFiles('.formcard input[type=file]', { name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from('date,amount\n2026-11-01,120.00\n') });
    await page.click('.formcard button.primary');
    const got = await want;
    expect(got?.values.file).toMatch(/^[0-9a-f-]{36}$/);
    const [doc] = await a.dal.find<{ filename: string }>('source_documents', { id: got!.values.file });
    expect(doc.filename).toBe('statement.csv');

    // 2. take over: the helper's browser on a page with a check
    await helper.page.goto(`${site.url}/login?next=${encodeURIComponent('/s/captcha/')}`); await helper.act({ action: 'login' });
    const runId = crypto.randomUUID();
    openScreen(a, { runId, kind: 'browser', agent: 'research', title: 'Supplier site', thread: () => thread, adminOnly: false, view: { screenshot: () => helper.screenshot(), input: (i: never) => helper.input(i), takeover: async (on: boolean) => { helper.takeover = on; } } });
    setTakeable(a, runId, true); setAway(a, runId, true);
    const back = askForm(a.dal, { threadId: thread, waitMs: 60_000, spec: { title: 'A person is needed on the page', intro: 'Please tick "I am not a robot".', remember: null, fields: [], takeover: { runId } } });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.formcard[data-takeover-screen]').waitFor();
    await shot('takeover-card');
    expect(await page.locator('.formcard button.primary').textContent()).toContain('Hand back');
    expect(await page.locator('.formcard a').count(), 'no link to a page of its own: the chat screen is the view').toBe(0);
    await takeOver(a, runId); // what clicking the chat screen does
    const box = (await helper.page.locator('input[type=checkbox]').boundingBox())!; // where the box is on the helper's page
    await drive(a, runId, { kind: 'click', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
    expect(site.ctx.log, 'the click reached the helper page').toContain('captcha-click');
    await Promise.all([page.waitForNavigation(), page.locator('.formcard button.primary').evaluate((b: HTMLElement) => b.click())]); // hand back (on a phone the card's foot sits under the message box while a screen is showing: noted in the handoff)
    expect((await back) !== null).toBe(true); await page.waitForLoadState('load');
    await releaseScreen(a, runId); // the runner does this when the card is answered
    expect(helper.takeover, 'handed back: the helper drives alone again').toBe(false);

    // 3. inline actions on an alert that points at a client's chat
    await a.dal.insert('loop_alerts', { id: crypto.randomUUID(), loop: 'unanswered_mail', agent: 'sales', key: `unanswered:${crypto.randomUUID()}`, summary: 'Ann Lee wrote 3 days ago and has had no reply', reason: 'Their last email is unanswered.', source: 'counterparty:x', link: `/chat/t/${thread}`, lane: 'work' });
    await page.goto(`${base}/inbox`); await page.locator('.snoozechips:visible button:has-text("Reply for me")').waitFor();
    await shot('inbox-alert');
    expect(await page.locator('.sayline input:visible').count()).toBe(1);
    await page.click('.snoozechips:visible button:has-text("Reply for me")');
    await page.waitForLoadState('load');
    const said = (await a.dal.find<{ content: string; role: string }>('chat_messages', { thread_id: thread })).filter((m) => m.role === 'user');
    expect(said.map((m) => m.content)).toContain('Please draft a reply to their last email.');
    expect(await page.locator('.card', { hasText: 'Ann Lee wrote' }).count(), 'the alert is done').toBe(0);
    await ctx.close();
  } finally { await helper.close(); await site.close(); await browser.close(); await new Promise((ok) => server.close(ok)); }
}, 180_000);
