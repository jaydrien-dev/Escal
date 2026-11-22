import { expect, test } from 'vitest';
import { updateBusinessPlanTool } from '../agents/plan-tools.ts';
import { startTask, type Ctx } from '../agents/team.ts';
import { createClient } from '../chat/clients.ts';
import { say } from '../strategy/strategy.ts';
import { bizView, myBusinessPage } from '../web/mybusiness.ts';
import { appDb, org } from './helpers.ts';

const c = { lang: 'en' as const, path: '/mybusiness' };

test('My business: empty at first, then each part the Admin wrote with what it rests on; nothing a helper wrote is run as markup', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const empty = myBusinessPage(c, await bizView(a));
  expect(empty).toContain('Nothing is written here yet');
  expect(empty).toContain('Help me find an idea');
  expect(empty).toContain('I already have an idea');
  const th = await createClient(a, 'Biz Chat', { email: 'b@client.example.test' });
  await say(a, 'user', 'I want to help people nearby who have too many small jobs and no time.', { threadId: th.threadId });
  const id = await startTask(a, 'admin', 'Write the plan', { threadId: th.threadId });
  const ctx = { a, deps: {} as never, task: { id, thread_id: th.threadId } as never, depth: 0, seen: new Set<string>() } as Ctx;
  const q = ['too many small jobs and no time'];
  await updateBusinessPlanTool.run({ section: 'customers', text: 'People nearby with no time.\n\n- Busy parents\n- <script>alert(1)</script> Shift workers', quotes: q }, ctx);
  await updateBusinessPlanTool.run({ section: 'next', text: 'Ask five neighbours what they would pay.', quotes: q, why: 'first step' }, ctx);
  const html = myBusinessPage(c, await bizView(a));
  expect(html).toContain('Who it is for');
  expect(html).toContain('<li>Busy parents</li>');
  expect(html).not.toContain('<script>alert');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('Based on 1 thing(s) you said or we read');
  expect(html).toContain('Not written yet'); // parts nobody has written are said to be empty, not hidden or invented
  expect(html).toContain('How it has changed (2)');
  expect(html).toContain('data-live-zone="mybusiness"');
  expect(html).not.toContain('TODO-TRANSLATE');
});

import { chromium } from 'playwright-core';
import { findBrowser } from '../evals/portal/browser.ts';

test.skipIf(!findBrowser())('My business fits a phone and a desktop, and the five tabs stay on one line', async () => {
  const at = new Date().toISOString(), s = (text: string, n = 1) => ({ text, sources: Array(n).fill('chat_message:x'), at, by: 'agent:admin' });
  const plan = { v: 2, changed: 'next', why: 'first step', sections: { summary: s('A weekend helper for small jobs near home.'), customers: s('People nearby with no time.\n\n- Busy parents\n- Shift workers', 2), next: s('Ask five neighbours what they would pay.') } } as never;
  const html = myBusinessPage(c, { plan, stage: 'plan', chosen: 'plan', versions: [plan], waiting: [{ id: 'a', section: 'What it sells' }], diagram: null, miles: [], owner: null, law: { on: false, rows: [], flags: [], errands: [] } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    for (const [name, size] of [['phone', { width: 390, height: 800 }], ['desktop', { width: 1280, height: 900 }]] as const) {
      const p = await (await browser.newContext({ viewport: size })).newPage();
      await p.setContent(html);
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
      const tops = await p.$$eval('nav.tabs a', (as) => as.map((a) => Math.round(a.getBoundingClientRect().top)));
      expect(tops).toHaveLength(4);
      if (name === 'phone') expect(new Set(tops).size, 'the tabs share one row on a phone').toBe(1);
      const words = await p.$$eval('nav.tabs a', (as) => as.map((a) => [a.textContent!.trim(), a.getBoundingClientRect().height]));
      if (name === 'phone') for (const [w, h] of words as [string, number][]) expect(h, `"${w}" is not broken across lines`).toBeLessThan(70);
      if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/biz-${name}.png` });
    }
  } finally { await browser.close(); }
});

test('My business reads in Malay and in Chinese, not in English with a marker', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  const view = await bizView(a);
  const ms = myBusinessPage({ ...c, lang: 'ms' }, view), zh = myBusinessPage({ ...c, lang: 'zh' }, view);
  expect(ms).toContain('Perniagaan saya');
  expect(ms).toContain('Bantu saya cari idea');
  expect(zh).toContain('我的生意');
  expect(zh).toContain('帮我找一个点子');
  for (const html of [ms, zh]) { expect(html).not.toContain('TODO-TRANSLATE'); expect(html).not.toContain('Help me find an idea'); }
});
