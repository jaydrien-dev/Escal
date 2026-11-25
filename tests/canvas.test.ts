import { expect, test } from 'vitest';
import { agentChat } from '../agents/chat.ts';
import { updateBusinessPlanTool } from '../agents/plan-tools.ts';
import { startTask, type Ctx } from '../agents/team.ts';
import { createClient } from '../chat/clients.ts';
import { beginBusiness, bizThreadId, ideaMode, stageOf } from '../plan/plan.ts';
import { say } from '../strategy/strategy.ts';
import { bizView, myBusinessPage } from '../web/mybusiness.ts';
import { appDb, org } from './helpers.ts';

// My business as a canvas: a picture of how the business works, tiles for each part, and a chat box beside them (founder, 24 Nov 2026).
const c = { lang: 'en' as const, path: '/mybusiness' };

test('before anything: three ways to start, including "Surprise me"; no chat box yet', async () => {
  const a = (await org(await appDb())).actor;
  const html = myBusinessPage(c, await bizView(a));
  expect(html).toContain('I already have an idea'); expect(html).toContain('Help me find an idea'); expect(html).toContain('Surprise me');
  expect(html).toContain('value="surprise"'); expect(html).not.toContain('class="bz-chat"');
});

test('"surprise me" starts the idea stage in a chat of its own, the Admin gets the surprise rules, and the page shows the canvas, the picture and the chat box', async () => {
  const a = (await org(await appDb())).actor;
  const id = await beginBusiness(a, 'surprise');
  expect(await stageOf(a)).toBe('ideation'); expect(await ideaMode(a)).toBe('surprise'); expect(await bizThreadId(a)).toBe(id);
  const seen: string[] = [];
  await agentChat(a, 'admin', 'hello', { model: 'x', promptVersion: 'x', write: async (s: string) => { seen.push(s); return 'ok'; } });
  expect(seen[0]).toMatch(/PICKING A BUSINESS FOR THE PERSON/); expect(seen[0]).toMatch(/at most three short questions/i); expect(seen[0]).not.toMatch(/ONE question at a time, in one to three/);
  const html = myBusinessPage(c, await bizView(a));
  expect(html).toContain('class="lp"'); expect(html).toContain('class="bz-canvas"'); expect(html).toContain('class="bz-chat"');
  expect(html).toContain(`action="/chat/t/${id}/send"`); expect(html).toContain('name="next" value="/mybusiness"');
  expect(html).toContain('surprise you'); // the Admin's opening line is in the chat box
  expect(html).not.toContain('Start another business'); // one business per person for now
  await expect(beginBusiness(a, 'plan')).resolves.toBeTruthy(); // before a plan is written it can still be started a different way
});

test('the landing page picture is drawn from the plan by code: written parts show, the rest say they come later, and nothing a helper wrote runs as markup', async () => {
  const a = (await org(await appDb())).actor;
  const th = await createClient(a, 'Biz Chat', { email: 'b@client.example.test' });
  await say(a, 'user', 'I want to help people nearby who have too many small jobs and no time.', { threadId: th.threadId });
  const id = await startTask(a, 'admin', 'Write the plan', { threadId: th.threadId });
  const ctx = { a, deps: {} as never, task: { id, thread_id: th.threadId } as never, depth: 0, seen: new Set<string>() } as Ctx;
  await updateBusinessPlanTool.run({ section: 'customers', text: '<script>alert(1)</script> Busy parents nearby', quotes: ['too many small jobs and no time'] }, ctx);
  const html = myBusinessPage(c, await bizView(a));
  const from = html.indexOf('<div class="lp"'), svg = html.slice(from, html.indexOf('lp-note', from));
  expect(svg).toContain('Busy parents nearby'); expect(svg).toContain('Written when you tell your Admin helper'); expect(svg).not.toContain('<script>'); expect(svg).toContain('&lt;script&gt;');
  const { canvasCss } = await import('../web/canvas-css.ts');
  expect(svg + canvasCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/); // colours are design variables only
});
