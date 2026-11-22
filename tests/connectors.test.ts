import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { setFlag } from '../config/flags.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { connectorStatuses } from '../integrations/status.ts';
import { listen } from '../web/server.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';
import { storage } from './fixtures.ts';

// The connections list in Settings: each state is read from what is really set up, a problem sorts first, a switch that is off says so, and no secret is ever shown. Screenshots: SHOT_DIR (connectors-*.png).
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');
const by = (list: Awaited<ReturnType<typeof connectorStatuses>>, id: string) => list.filter((x) => x.id === id);

test('states come from what is really set up, and no secret is shown', async () => {
  const a = (await org(await appDb())).actor;
  const none = await connectorStatuses(a.dal, {});
  expect(by(none, 'model')[0]).toMatchObject({ state: 'not_set_up', detail: { key: 'conn.d.modelMissing' } });
  expect(by(none, 'jev')[0].state).toBe('not_set_up');
  expect(by(none, 'mailbox')[0]).toMatchObject({ state: 'not_set_up', detail: { key: 'conn.d.mailboxNone' } });
  expect(by(none, 'sending')[0]).toMatchObject({ state: 'off' }); // the switch is off by default
  expect(by(none, 'whatsapp')[0].state).toBe('off');
  expect(by(none, 'drawing')[0].state).toBe(findBrowser() ? 'connected' : 'not_set_up'); // whether this server can draw pictures and PDFs

  const env = { OPENROUTER_API_KEY: 'sk-or-SECRET-VALUE', LLM_MODEL: 'some/model', TYPESAFE_API_KEY: 'ts-SECRET-VALUE', E2B_API_KEY: 'e2b-SECRET-VALUE', STT_API_KEY: 'stt-SECRET-VALUE' };
  const set = await connectorStatuses(a.dal, env);
  expect(by(set, 'model')[0]).toMatchObject({ state: 'connected', detail: { params: { model: 'some/model' } } });
  expect(by(set, 'jev')[0].state).toBe('connected');
  expect(by(set, 'machines')[0].state).toBe('connected'); // set up, and the two switches are on by default
  expect(by(set, 'voice')[0].state).toBe('connected');
  expect(JSON.stringify(set)).not.toContain('SECRET-VALUE'); // only whether it is there

  await setFlag(a.dal, 'machine_portals', false, 'x'); await setFlag(a.dal, 'machine_computer', false, 'x');
  expect(by(await connectorStatuses(a.dal, env), 'machines')[0]).toMatchObject({ state: 'off', detail: { key: 'conn.d.machinesOff' } });
});

test('sending on with no way to send is a problem, and problems come first', async () => {
  const a = (await org(await appDb())).actor;
  await setFlag(a.dal, 'third_party_send', true, 'x');
  await a.dal.insert('integration_connections', { id: randomUUID(), provider: 'web_page', scopes: ['read'], status: 'error' });
  const list = await connectorStatuses(a.dal, { LLM_BASE_URL: 'http://localhost:11434/v1', LLM_MODEL: 'local-model' });
  expect(by(list, 'sending')[0]).toMatchObject({ state: 'attention', detail: { key: 'conn.d.sendingNoWay' } });
  expect(by(list, 'model')[0].state).toBe('connected'); // a local model needs no key
  expect(by(list, 'other')[0]).toMatchObject({ state: 'attention', label: 'web page' });
  const states = list.map((x) => x.state), order = ['attention', 'connected', 'off', 'not_set_up'];
  expect(states).toEqual([...states].sort((x, y) => order.indexOf(x) - order.indexOf(y))); // sorted: what needs a person is at the top
  expect(states[0]).toBe('attention');
  const sendingSmtp = await connectorStatuses(a.dal, { SMTP_HOST: 'smtp.example.test', SMTP_FROM: 'a@example.test' });
  expect(by(sendingSmtp, 'sending')[0].state).toBe('connected'); // a mail server counts as a way to send
});

test.skipIf(!findBrowser())('Settings shows the connections near the top, with a word and a symbol for each state, and fits a phone', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(), o = await org(db);
  await o.actor.dal.insert('integration_connections', { id: randomUUID(), provider: 'web_page', scopes: ['read'], status: 'error' });
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: {} }; } } });
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [name, size] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 800 }]] as const) {
      const page = await (await browser.newContext({ viewport: size })).newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
      await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
      await page.goto(`${base}/organisation/settings`);
      // Organisation settings keeps each group folded (17 Nov 2026): the list is one tap away, under "Connections", and its heading says how many need a person.
      await page.screenshot({ path: join(SHOTS, `connectors-${name}-folded.png`) });
      await page.locator('summary', { hasText: 'Connection status' }).click();
      expect(await page.locator('li.conn-row').count()).toBeGreaterThanOrEqual(8);
      await page.screenshot({ path: join(SHOTS, `connectors-${name}.png`) }); // taken before the checks, so a failing check still leaves a picture to look at
      expect(await page.locator('li.conn-row').first().textContent()).toContain('Needs attention'); // the problem is first
      expect(await page.locator('.connectors h2').textContent()).toContain('1 need attention');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name}: no sideways scroll`).toBe(true);
      await page.screenshot({ path: join(SHOTS, `connectors-${name}.png`) });
    }
  } finally { await browser.close(); server.close(); }
}, 120_000);
