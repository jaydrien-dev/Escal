import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { createApproval, createWorkflow } from '../approvals/approvals.ts';
import { startTask } from '../agents/team.ts';
import { askForm } from '../chat/forms.ts';
import { newThread } from '../chat/chat.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import { ingest } from '../ingestion/ingest.ts';
import { addPortal, setPortalsOn } from '../portals/portals.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// Every card in a real browser, phone size: the preview, the comparison, the day chips, the job strip with Stop and a file card (and the file really downloads), and the Inbox with
// snooze chips, the "while you were away" strip and the pointer to a chat that is waiting. Screenshots go to SHOT_DIR for a person to look at.
const SHOTS = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');

test.skipIf(!findBrowser())('the dynamic cards in a real browser', async () => {
  mkdirSync(SHOTS, { recursive: true });
  const db = await appDb(); const o = await org(db); const a = o.actor; const st = storage();
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, st, 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, acceptDownloads: true });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[name=email]', 'a@x.test'); await page.fill('input[name=password]', PW); await page.fill('input[name=code]', totpNow(o.secret));
    await page.click('button[type=submit], button.primary, form button'); await page.waitForLoadState('load');
    const thread = await newThread(a, { title: 'Supplier site', agent: null });
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `cards-${n}.png`) });
    const ask = (spec: Parameters<typeof askForm>[1]['spec']) => { const p = askForm(a.dal, { spec, threadId: thread, waitMs: 60_000 }); return p; };

    // 1. the preview: no boxes, "Do it"
    const prev = ask({ title: 'Open shop.example.test?', remember: null, fields: [], preview: { doLabel: 'Do it', lines: ['Goal: download the latest price list', 'It looks at the site and may download files. It is read-only: it never submits, orders, pays or changes anything.', 'It takes about a minute and uses a little AI and computer time.'] } });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.formcard').waitFor();
    await shot('preview');
    expect(await page.locator('.formcard input:not([type=hidden])').count()).toBe(0);
    await page.click('.formcard button.primary');
    expect((await prev)?.values).toEqual({});

    // 2. the comparison: a table and tap-to-pick chips
    const cmp = ask({ title: 'Which supplier?', remember: null, table: { head: ['', 'Alpha', 'Beta'], rows: [['Price per unit', 'USD 4.20', 'USD 4.50'], ['Lead time', '7 days', '3 days'], ['Terms', '30 days', 'Prepaid']] }, fields: [{ key: 'pick', label: 'Your pick', type: 'choice', options: ['Alpha', 'Beta'] }] });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.formcard table.compare').waitFor();
    await shot('compare');
    await page.locator('.formcard .chips label >> nth=1').click(); await page.click('.formcard button.primary');
    expect((await cmp)?.values.pick).toBe('Beta');

    // 3. days to tap, or two dates
    const days = ask({ title: 'Which days?', remember: null, fields: [{ key: 'd', label: 'Days', type: 'range' }] });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.formcard').waitFor();
    await shot('days');
    await page.locator('.formcard .chips label', { hasText: 'last week' }).click(); await page.click('.formcard button.primary');
    expect((await days)?.values.d).toBe('last week');

    // 4. the job strip: one running with Stop, one done with a file card
    await setPortalsOn(a, true);
    const portal = await addPortal(a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: 'u', password: 'p', understood: true });
    const doc = await ingest(a, st, { filename: 'prices.csv', bytes: Buffer.from('item,price\nWIDGET-A,4.20\nWIDGET-B,12.75\n') });
    await a.dal.insert('portal_runs', { id: crypto.randomUUID(), portal_id: portal.id, goal: 'Download the latest price list', requested_by: 'agent:admin', thread_id: thread, status: 'done', how: 'model', document_ids: [doc.id], steps: [{ action: 'login', result: 'Signed in with the stored credentials.' }, { action: 'click', name: 'price lists', result: 'Clicked 3.' }, { action: 'click', name: 'download csv', result: 'Downloaded prices.csv.' }], finished_at: new Date().toISOString() });
    const running = crypto.randomUUID();
    await a.dal.insert('portal_runs', { id: running, portal_id: portal.id, goal: 'Find the invoices for last week', requested_by: 'agent:admin', thread_id: thread, status: 'running', how: 'model', steps: [{ action: 'login', result: 'Signed in with the stored credentials.' }, { action: 'click', name: 'invoices', result: 'Clicked 4.' }] });
    await page.goto(`${base}/chat/t/${thread}`); await page.locator('.jobstrip').first().waitFor();
    await shot('jobs');
    expect(await page.locator('.jobstrip').count()).toBe(2);
    expect(await page.locator('.jobstrip button', { hasText: 'Stop' }).count()).toBe(1); // only the running one
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('.filecard a:has-text("Open")')]);
    expect(download.suggestedFilename()).toBe('prices.csv');
    await page.goto(`${base}/chat/t/${thread}`);
    await page.click('.jobstrip button:has-text("Stop")');
    await page.waitForLoadState('load');
    expect((await a.dal.find('audit_log', { action: 'portal.stop_requested' })).length, 'Stop was pressed and recorded').toBe(1);
    await page.goto(`${base}/chat/t/${thread}/file/${crypto.randomUUID()}`); // a file that is not in this chat's jobs is not served
    expect(page.url()).toContain(`/chat/t/${thread}`);

    // 5. the Inbox: a card with snooze chips, the away strip, and a pointer to a chat that is waiting
    const wf = await createWorkflow(a, 'Follow-up');
    const ap = await createApproval(a.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:builder', modelVersion: 'm', promptVersion: 'p', deadline: new Date(Date.now() + 86_400_000),
      proposal: { change: 'Change the WIDGET-B price from 1,200 to 1,350 USD.', before: { price: 1200 }, after: { price: 1350 }, source: { type: 'email', ref: 'source_document:a#1', link: '/s' }, confidence: { score: 'pending', reason: 'r' }, suggested_action: 'approve' } });
    const t1 = await startTask(a, 'admin', 'File the statements');
    await a.dal.update('agent_tasks', { status: 'done', thread_id: thread, result: { summary: 'Filed 3 statements and found nothing odd.', evidence: [] } }, { id: t1 });
    const other = await newThread(a, { title: 'Needs a sign-in', agent: null });
    void askForm(a.dal, { spec: { title: 'Sign in to shop.example.test', remember: 'Remember', fields: [{ key: 'u', label: 'Username', type: 'text' }] }, threadId: other, waitMs: 60_000 });
    await new Promise((ok) => setTimeout(ok, 100));
    await page.goto(`${base}/inbox`);
    await page.locator('.snoozechips').first().waitFor();
    await shot('inbox');
    expect(await page.locator('.formcard').count(), 'no form in the Inbox').toBe(0);
    expect(await page.locator('a:has-text("Answer in Needs a sign-in")').count(), 'a pointer to the waiting chat').toBe(1);
    expect(await page.locator('.awaystrip').count()).toBe(1);
    expect(await page.locator('.card', { hasText: 'WIDGET-B' }).count()).toBe(1);
    await page.click('.snoozechips button[value=tomorrow]');
    await page.waitForLoadState('load');
    expect(await page.locator('.card', { hasText: 'WIDGET-B' }).count(), 'a snoozed card is gone until tomorrow').toBe(0);
    void ap;
    await ctx.close();
  } finally { await browser.close(); await new Promise((ok) => server.close(ok)); }
}, 180_000);

export type { Page };
