import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { postState } from '../agents/team.ts';
import { activeBrief, raiseBriefing } from '../chat/briefing.ts';
import { roomOf } from '../chat/briefroom.ts';
import { createClient } from '../chat/clients.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// The Workspace of a client in a real browser: the tab pulses for a waiting briefing, a helper card shows its state, the chat shows the helpers' words, and the briefing room works end to end
// (Call a briefing, say the goal, a helper pulses with a question, the owner answers, everyone glows green, End briefing). Pictures go to SHOT_DIR (briefing-*.png) to be looked at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');
const brain = async (req: { system: string; messages: { content: unknown }[] }) => {
  const who = /^You are the (.*?)(?:,| of a business)/.exec(req.system)?.[1] ?? '';
  const answered = String(req.messages.at(-1)!.content).includes('The owner answered');
  return { content: JSON.stringify(who.startsWith('Research') && !answered ? { ask: 'Which suppliers may I use? I suggest Alpha and Beta.' } : { ask: '' }), toolCalls: [] };
};

test.skipIf(!findBrowser())('the workspace and the briefing room, in a real browser', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db), a = o.actor;
  const c = await createClient(a, 'Acme', { email: 'a@acme.test' });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, thread_id: c.threadId, agent: 'admin', content: 'Research checks our records first; Sales prices it after.' });
  await postState(a.dal, c.threadId, 'research', 'doing', 'Check our records for Acme');
  const server = await listen(db, storage(), 0, { jev: { threshold: 0.7, client: { async call() { throw new Error('unused'); } } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' }, team: { brain, st: storage(), jev: undefined } } as never);
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, w, h] of [['desktop', 1280, 900], ['phone', 375, 800]] as const) {
      const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret)); await page.click('form button.primary');
      await page.waitForLoadState('load');
      await page.goto(`${base}/chat`); await page.screenshot({ path: join(SHOTS, `briefing-${name}-0-home.png`) });
      await raiseBriefing(a.dal, c.threadId, { scope: 'goal', goal: 'A standing order for a year', questions: [{ key: 'supplier', ask: 'Which supplier?', default: 'Alpha' }], allow: ['reminder'] }); // a card waiting: the tab pulses
      await page.goto(`${base}/chat/t/${c.threadId}`);
      await page.waitForFunction(() => /Check our records/.test(document.querySelector('.helpcard[data-agent=research] .card-state')?.textContent ?? ''), null, { timeout: 15000 });
      expect(await page.$eval('nav.tabs a.pulse', (x) => x.textContent)).toContain('Workspace');
      expect(await page.$eval('.bubbles', (x) => x.textContent)).toContain('Research checks our records'); // the helpers' words
      expect(await page.$('form.composer')).not.toBeNull(); // the small box is back beside Call a briefing
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-workspace.png`) });
      // The room
      await page.click('[data-room=open]');
      await page.waitForSelector('.room', { state: 'visible' });
      await page.click('.room-start .room-type');
      await page.fill('.room-start textarea', 'Win the yearly supply order');
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-1-start.png`) });
      await page.click('.room-start button.primary');
      await page.waitForSelector('.room-agent[data-agent=research][data-state=asking]', { timeout: 15000 });
      await page.waitForSelector('.room-agent[data-agent=sales][data-state=clear]');
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-2-asking.png`) });
      await page.click('.room-agent[data-agent=research]');
      expect(await page.textContent('.room-q')).toContain('Alpha and Beta');
      await page.click('.room-answer .room-type');
      await page.fill('.room-answer textarea', 'Alpha only');
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-3-answer.png`) });
      await page.click('.room-answer button.primary');
      await page.waitForSelector('.room-end', { state: 'visible', timeout: 15000 });
      await page.click('.room-agent[data-agent=sales]'); // a helper that is clear can be briefed on its own
      expect(await page.textContent('.room-q')).toContain('Brief this helper on its own'); expect(await page.textContent('.room-answer .primary')).toBe('Brief it');
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-3b-brief-one.png`) });
      if (name === 'phone') { expect(await page.isVisible('.room-same')).toBe(true); expect(await page.isChecked('.room-end input[value=reminder]')).toBe(true); } // the second briefing starts from last time's permissions
      else await page.check('.room-end input[value=reminder]');
      await page.screenshot({ path: join(SHOTS, `briefing-${name}-4-done.png`) });
      await page.click('.room-end button.primary');
      await page.waitForSelector('.room', { state: 'hidden', timeout: 15000 });
      expect((await roomOf(a, c.threadId)).open).toBe(false);
      const brief = (await activeBrief(a.dal, c.threadId))!;
      expect(brief.allow).toEqual(['reminder']); expect(brief.goal).toBe('Win the yearly supply order'); expect(brief.facts.flat().join(' ')).toContain('Alpha only');
    }
  } finally { await browser.close(); server.close(); }
}, 120000);
