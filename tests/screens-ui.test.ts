import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { newThread } from '../chat/chat.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, USER, startScenarioSite } from '../evals/portal/scenarios.ts';
import { closeScreen, openScreen, screenNote, setTakeable, stepGate } from '../portals/screens.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// The screens in a real browser (founder, 15 Nov 2026): the layouts and the tabs, the helper's cursor with its name, a click on the picture asking "Take over?", the helper stopping at the end of
// its step and carrying on from the page as the person leaves it, and the small tile on the Helpers page. The helper's browser is a real one on the invented awkward site. Screenshots go to SHOT_DIR.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test.skipIf(!findBrowser())('layouts and tabs, a labelled cursor, take over by clicking the screen, and its own page: all in a real browser', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db), a = o.actor;
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const site = await startScenarioSite();
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  const helper = await Session.open(site.url, { username: USER, password: PASSWORD }, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
  const runId = crypto.randomUUID(), other = crypto.randomUUID();
  let stop = false, told: string | null = null;
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const thread = await newThread(a, { title: 'Supplier site', agent: null });
    await helper.page.goto(`${site.url}/login?next=${encodeURIComponent('/s/captcha/')}`); await helper.act({ action: 'login' });
    const box = (await helper.page.locator('input[type=checkbox]').boundingBox())!;
    const liveLog: Record<string, unknown>[] = [];
    const live = async () => { // pictures from the real Chrome as fast as it can give them; what a person sends is done in it
      const frames: ((b: Buffer) => void)[] = []; let on = true;
      const timer = setInterval(async () => { if (!on) return; try { const shot = await helper.screenshot(); for (const f of frames) f(shot.jpeg); } catch { /* the page is busy */ } }, 100);
      return { onFrame: (cb: (b: Buffer) => void) => void frames.push(cb), onClose: () => undefined, send: (m: object) => { if ((m as { t?: string }).t === 'takeover') { helper.takeover = true; return; } liveLog.push(m as Record<string, unknown>); void helper.liveInput(m as never); }, close: () => { on = false; clearInterval(timer); } };
    };
    const view = { live, size: { width: 1100, height: 800 }, screenshot: () => helper.screenshot(), input: (i: Parameters<typeof helper.input>[0]) => helper.input(i), takeover: async (on: boolean) => { helper.takeover = on; } };
    openScreen(a, { runId, kind: 'browser', agent: 'research', title: 'Supplier site', thread: () => thread, adminOnly: false, view });
    setTakeable(a, runId, true);
    // The helper, as the runner drives it: the top of each step asks the gate, which holds it while a person drives.
    const gate = stepGate(a, runId, () => stop);
    const loop = (async () => { while (!stop) { const n = await gate(); if (n) told = n; await sleep(100); } })();

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
    await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
    await page.evaluate(() => localStorage.removeItem('escal.screen'));

    // 1. The panel is always there (Side by default), and a screen that is already running is switched to by itself: no button to press.
    await page.goto(`${base}/chat/t/${thread}`);
    expect(await page.locator('.chat-shell').getAttribute('data-layout')).toBe('side');
    expect(await page.locator('.screen-panel').isVisible()).toBe(true);
    expect(await page.locator('[data-layout=off]').count(), 'there is no Off: the screen stays in the chat').toBe(0);
    await page.waitForFunction(() => { const i = document.querySelector('.screen-stage .screen-pic') as HTMLImageElement | null, c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return (!!i && !i.hidden && i.naturalWidth > 0) || (!!c && !c.hidden && c.width > 0); }, undefined, { timeout: 15_000 });
    expect(await page.locator('.screen-home').isVisible(), 'Home gives way to the helper that started').toBe(false);
    expect(await page.locator('.screen-tab').first().textContent(), 'Home is always the first tab').toBe('Home');
    const pb = (await page.locator('.screen-panel').boundingBox())!, mb = (await page.locator('.chat-main').boundingBox())!;
    expect(pb.x, 'the screen is left of the chat').toBeLessThan(mb.x); expect(pb.width).toBeGreaterThan(300);
    await page.screenshot({ path: join(SHOTS, 'screens-side.png') });

    // 1b. Home is one tap away: the six helpers with what each does and phrases to start with; a phrase goes into the message box with the blank part selected.
    await page.locator('.screen-tab', { hasText: 'Home' }).click();
    await page.locator('.screen-home').waitFor();
    expect(await page.locator('.helpcard').count()).toBe(6);
    for (const n of ['Sales and service', 'Research', 'Admin', 'Secretary', 'Marketing']) expect(await page.locator('.helpcard strong', { hasText: n }).count()).toBeGreaterThan(0);
    expect(await page.locator('.helpcard .cmd').count()).toBe(18);
    expect(await page.locator('.facts').textContent()).toContain('Ask first');
    // 1c. The top of Home is the live view, the cards are at the bottom; what the helpers do is drawn from their state rows (blinking = acting, still = idle).
    const { postState } = await import('../agents/team.ts');
    await postState(a.dal, thread, 'sales', 'talking', 'admin');
    await postState(a.dal, thread, 'research', 'doing', 'Find out who Acme is');
    await page.waitForSelector('.flow-actor[data-agent=research][data-state=doing]', { timeout: 15000 });
    expect(await page.locator('.flow-actor[data-agent=sales] .flow-cap').textContent()).toContain('talking with');
    expect(await page.locator('.flow-actor[data-agent=admin]').getAttribute('data-state'), 'a helper doing nothing is idle').toBe('idle');
    expect(await page.locator('.flow-actor[data-agent=research] .avatar').evaluate((e) => getComputedStyle(e).animationName), 'acting helpers blink').toBe('flowblink');
    expect(await page.locator('.flow-actor[data-agent=admin] .avatar').evaluate((e) => getComputedStyle(e).animationName), 'idle helpers do not').toBe('none');
    expect((await page.locator('.home-flow').boundingBox())!.y).toBeLessThan((await page.locator('.home-bottom').boundingBox())!.y);
    expect(await page.locator('.flow-event').count()).toBeGreaterThan(0);
    await page.screenshot({ path: join(SHOTS, 'screens-home.png') });
    await page.locator('.helpcard[data-agent=research] .cmd').first().click();
    expect(await page.locator('#msg').inputValue()).toContain('Research: go to');
    expect(await page.evaluate(() => { const t = document.getElementById('msg') as HTMLTextAreaElement; return t.value.slice(t.selectionStart, t.selectionEnd); }), 'the blank part is selected so typing replaces it').toBe('\u2026');
    await page.locator('#msg').fill('');
    await page.locator('.screen-tab', { hasText: 'Research' }).click();
    await page.waitForFunction(() => { const i = document.querySelector('.screen-stage .screen-pic') as HTMLImageElement | null, c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return (!!i && !i.hidden && i.naturalWidth > 0) || (!!c && !c.hidden && c.width > 0); }, undefined, { timeout: 15_000 });

    // 3. The helper clicks: a cursor with its name goes where it clicked, and a line says what it is doing.
    screenNote(a, runId, { kind: 'click', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), text: 'Opening "I am not a robot"' });
    await page.locator('.screen-stage .screen-cursor:not([hidden]) .screen-who').waitFor({ timeout: 10_000 });
    expect(await page.locator('.screen-stage .screen-who').textContent()).toBe('Research');
    expect(await page.locator('.screen-stage .screen-cap').textContent()).toContain('Research: Opening "I am not a robot"');
    const left = await page.locator('.screen-stage .screen-cursor').evaluate((e) => (e as HTMLElement).style.left);
    expect(Math.abs(parseFloat(left) - (100 * (box.x + box.width / 2)) / 1100)).toBeLessThan(0.5);
    expect(await page.locator('.screen-stage .screen-live').isVisible(), 'a Live badge while the screen is running').toBe(true);
    await page.screenshot({ path: join(SHOTS, 'screens-cursor.png') });

    // 4. A second helper starts: tabs appear, the newest is spotlighted, and a click on a tab switches.
    openScreen(a, { runId: other, kind: 'terminal', agent: 'admin', title: 'Computer', thread: () => thread, adminOnly: false });
    await a.dal.insert('portal_runs', { id: other, kind: 'computer', portal_id: null, goal: 'Add up', requested_by: 'agent:admin', task_id: null, thread_id: thread, how: 'model' });
    await a.dal.update('portal_runs', { steps: [{ action: 'shell', name: 'python totals.py', result: 'exit 0' }] }, { id: other });
    await page.locator('.screen-tab').nth(2).waitFor({ timeout: 10_000 });
    expect(await page.locator('.screen-tab').count(), 'Home and one tab for each helper').toBe(3);
    await page.locator('.screen-term:not([hidden])').waitFor({ timeout: 10_000 });
    expect(await page.locator('.screen-term').textContent()).toContain('$ python totals.py');
    await page.screenshot({ path: join(SHOTS, 'screens-tabs.png') });
    await page.locator('.screen-tab', { hasText: 'Research' }).click();
    await page.waitForFunction(() => { const i = document.querySelector('.screen-stage .screen-pic') as HTMLImageElement | null, c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return (!!i && !i.hidden && i.naturalWidth > 0) || (!!c && !c.hidden && c.width > 0); }, undefined, { timeout: 10_000 });
    await closeScreen(a, other);

    // 5. A LIVE screen: it is a canvas fed by the machine, and clicking it takes control at once (no question). The click, the keys and the wheel go to the real page, and the helper is told on handing back.
    await page.locator('.screen-canvas:not([hidden])').waitFor({ timeout: 15_000 });
    expect(await page.locator('.screen-live').isVisible()).toBe(true);
    const cv = (await page.locator('.screen-canvas').boundingBox())!, nat = await page.evaluate(() => { const c = document.querySelector('.screen-canvas') as HTMLCanvasElement; return { w: c.width, h: c.height }; });
    expect(nat).toEqual({ w: 1100, h: 800 });
    await page.screenshot({ path: join(SHOTS, 'screens-live.png') });
    const t0 = Date.now();
    await page.mouse.click(cv.x + ((box.x + box.width / 2) * cv.width) / nat.w, cv.y + ((box.y + box.height / 2) * cv.height) / nat.h);
    for (let i = 0; i < 100 && !site.ctx.log.includes('captcha-click'); i++) await sleep(25);
    const took = Date.now() - t0;
    expect(site.ctx.log, 'the click on the live screen reached the helper\'s page').toContain('captcha-click');
    console.log(`click on the live screen to the page: ${took} ms (locally: no network to a machine)`); expect(took).toBeLessThan(2500);
    expect(await page.locator('.screen-ask').isVisible(), 'no question before taking over').toBe(false);
    await page.locator('.screen-pad:not([hidden])').waitFor({ timeout: 10_000 });
    expect(helper.takeover, 'the person\'s hands are in').toBe(true);
    await page.mouse.move(cv.x + 50, cv.y + 50); await page.mouse.move(cv.x + 80, cv.y + 90);
    await page.keyboard.type('hi'); await page.keyboard.press('Enter'); await page.mouse.wheel(0, 300);
    for (let i = 0; i < 60 && !liveLog.some((m) => m.t === 'wheel'); i++) await sleep(25);
    const kinds = new Set(liveLog.map((m) => m.t));
    for (const k of ['down', 'up', 'move', 'key', 'wheel']) expect(kinds.has(k), `a ${k} was sent to the machine`).toBe(true);
    expect(liveLog.filter((m) => m.t === 'key' && m.d === 'down').map((m) => m.k)).toEqual(['h', 'i', 'Enter']);
    await page.screenshot({ path: join(SHOTS, 'screens-driving.png') });
    await page.click('.screen-back');
    for (let i = 0; i < 40 && !told; i++) await sleep(100);
    expect(told).toContain('exactly as they left it'); expect(helper.takeover, 'handed back: the helper drives alone again').toBe(false);
    await page.locator('.screen-pad').waitFor({ state: 'hidden', timeout: 10_000 });
    const before = liveLog.length; await page.mouse.move(cv.x + 20, cv.y + 20); await page.keyboard.press('x'); await sleep(200);
    expect(liveLog.length, 'handed back: what is done on the screen is not sent').toBe(before);

    // 6. The choice is remembered, and "Wide" drops the chat list for the screen.
    await page.click('[data-layout=theater]');
    expect(await page.locator('.chat-side').isVisible()).toBe(false);
    await page.screenshot({ path: join(SHOTS, 'screens-wide.png') });
    await page.reload(); expect(await page.locator('.chat-shell').getAttribute('data-layout')).toBe('theater');
    await page.click('[data-layout=top]');
    const tb = (await page.locator('.screen-panel').boundingBox())!, cb = (await page.locator('.chat-main').boundingBox())!;
    expect(tb.y, 'the screen is above the chat').toBeLessThan(cb.y);
    await page.screenshot({ path: join(SHOTS, 'screens-top.png') });

    // 7. A screen opens on its own page too (there is no Helpers page with tiles any more).
    await page.goto(`${base}/screens/${runId}`);
    await page.locator('.screen-full[data-fixed] .screen-pic').waitFor();
    await page.waitForFunction(() => { const i = document.querySelector('.screen-full .screen-pic') as HTMLImageElement | null, c = document.querySelector('.screen-full .screen-canvas') as HTMLCanvasElement | null; return (!!i && i.naturalWidth > 0) || (!!c && !c.hidden && c.width > 0); }, undefined, { timeout: 10_000 });
    expect(await page.locator('h1').textContent()).toContain('Research');

    // 8. When the job ends the chat goes back to Home by itself (only Home is left), and phones get the screen above the chat.
    await page.goto(`${base}/chat/t/${thread}`);
    await page.waitForFunction(() => { const i = document.querySelector('.screen-stage .screen-pic') as HTMLImageElement | null, c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement | null; return (!!i && !i.hidden && i.naturalWidth > 0) || (!!c && !c.hidden && c.width > 0); }, undefined, { timeout: 15_000 }); // switched to the running screen
    await closeScreen(a, runId);
    await page.locator('.screen-tab.ended').waitFor({ timeout: 10_000 }); // the screen does not vanish: its tab stays, marked done, with the last picture, for a while
    expect(await page.locator('.screen-home').isVisible()).toBe(false);
    expect(await page.evaluate(() => { const c = document.querySelector('.screen-stage .screen-canvas') as HTMLCanvasElement; return !c.hidden && c.width > 0; }), 'the last picture stays (the canvas keeps what it drew)').toBe(true);
    await page.locator('.screen-tab', { hasText: 'Home' }).click(); // Home is always one tap away
    await page.locator('.screen-home').waitFor();
    stop = true; await loop;
    const phone = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const pp = await phone.newPage(); await pp.goto(`${base}/login`);
    await pp.fill('input[name=email]', 'a@x.test'); await pp.fill('input[name=password]', PW); await pp.fill('input[name=code]', totpNow(o.secret));
    await pp.click('button[type=submit], button.primary, form button'); await pp.waitForLoadState('load');
    await pp.goto(`${base}/chat/t/${thread}`); await pp.click('[data-layout=side]');
    const s1 = (await pp.locator('.screen-panel').boundingBox())!, s2 = (await pp.locator('.chat-main').boundingBox())!;
    expect(s1.y).toBeLessThan(s2.y); expect(s1.x + s1.width).toBeLessThanOrEqual(391);
    await pp.screenshot({ path: join(SHOTS, 'screens-phone.png') });
  } finally { stop = true; await closeScreen(a, runId).catch(() => undefined); await browser.close(); await helper.close().catch(() => undefined); await site.close(); server.close(); }
}, 120_000);
