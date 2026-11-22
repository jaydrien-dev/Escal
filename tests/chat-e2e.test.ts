import type { AddressInfo } from 'node:net';
import { describe, expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { screensFor } from '../portals/screens.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// THE WHOLE PATH, as a person uses it: sign in, type a sentence in a chat, and watch what the page does. Real server with its real services (the real Jev and model, a real E2B machine), off unless asked:
//   E2E=1 node --env-file=.env ./node_modules/vitest/vitest.mjs run tests/chat-e2e.test.ts
// It prints what the chat showed every few seconds, so a silent stop is visible: a card waiting for "Do it", a helper waiting for a worker, a switch that is off, a screen that opened.
const on = process.env.E2E === '1' && !!process.env.E2B_API_KEY && !!process.env.OPENROUTER_API_KEY;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const plain = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe.skipIf(!on)('the real server, a real sentence in a chat', { timeout: 300_000 }, () => {
  test('"research agent please go to books.toscrape.com and find the price of ..." shows a screen and the answer comes back in the same chat', async () => {
    const db = await appDb(), o = await org(db), a = o.actor;
    delete process.env.OAUTH_REDIRECT_BASE_URL;
    const server = await listen(db, storage(), 0); // no stand-ins: the real services
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const jar: Record<string, string> = {};
      const go = async (path: string, body?: Record<string, string>) => {
        const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
        for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
        return { res, text: await res.text() };
      };
      await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
      const started = await go('/chat/start', { text: 'research agent please go to https://books.toscrape.com and find the price of "It\'s Only the Himalayas"' });
      const chat = started.res.headers.get('location')!; expect(chat).toMatch(/^\/chat\/t\//);
      const thread = chat.split('/').pop()!;
      let sawScreen = '', answered = '', last = '';
      for (let i = 0; i < 90 && !answered; i++) {
        const page = plain((await go(chat)).text);
        const shows = [/Working it out/.test(page) && 'strip:working-it-out', /Waiting for a free helper/.test(page) && 'strip:waiting-for-worker', /Open .{0,40}\?/.test(page) && /Do it/.test(page) && 'CARD:waiting-for-Do-it', /Needs you/.test(page) && 'needs-you', /switched off/.test(page) && 'SWITCH-OFF-message'].filter(Boolean).join(' ');
        const open = screensFor(a, thread);
        if (open.length && !sawScreen) sawScreen = `${open[0].kind}/${open[0].agent}/${open[0].title}`;
        const line = `t+${i * 3}s ${shows || '(nothing new on the page)'}${open.length ? ` SCREEN:${open[0].kind}` : ''}`;
        if (line !== last) console.log(line); last = line;
        const m = /Finished\.([^]*?)(?: Reply| Message|$)/.exec(page); if (/45\.17/.test(page)) answered = (m?.[0] ?? '45.17').slice(0, 300);
        await sleep(3000);
      }
      console.log('CHAT AT THE END:', plain((await go(chat)).text).replace(/.*Handled by the Research agent/, '').slice(0, 1400));
      console.log('SCREEN WAS OPEN:', sawScreen || 'NEVER'); console.log('ANSWER IN CHAT:', answered || 'NEVER');
      expect(sawScreen, 'a screen opened').toBeTruthy(); expect(answered).toMatch(/45\.17/);
    } finally { server.close(); }
  });
});
