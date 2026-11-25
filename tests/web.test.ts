import { PUSH_SCRIPT } from '../web/live.ts';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

import { totpNow } from '../accounts/crypto.ts';
import { createApproval, getApproval, type Proposal } from '../approvals/approvals.ts';
import { checkOrderConfirmation } from '../extraction/confirmation.ts';
import { ingest } from '../ingestion/ingest.ts';
import { bulkSafe, groupInbox, moneyAtRisk, summaryLine } from '../web/inbox.ts';
import { LANGS, MARK, strings, t } from '../web/i18n.ts';
import { listen } from '../web/server.ts';
import { tokens } from '../web/tokens.ts';
import { fixture, fixtureAssist, seedQuote, storage } from './fixtures.ts';
import { addMember, appDb, org, PW } from './helpers.ts';

// --- WCAG AA contrast over the Ledger tokens -------------------------------------------------
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const colour = (n: string) => tokens.color.tokens.find((c) => c.name === n)!.value;

test('every text token on every background token meets WCAG AA (4.5:1); controls and fills meet 3:1', () => {
  const text = ['ink', 'body', 'muted', 'brand', 'success', 'danger'], backgrounds = ['surface-0', 'surface-100'];
  for (const f of text) for (const b of backgrounds) expect(ratio(colour(f), colour(b)), `${f} on ${b}`).toBeGreaterThanOrEqual(4.5);
  expect(ratio(colour('surface-0'), colour('brand')), 'text on a brand fill').toBeGreaterThanOrEqual(4.5);
  expect(ratio(colour('border-control'), colour('surface-0')), 'control outline').toBeGreaterThanOrEqual(3);
  // The placeholder status tokens are aliases of approved ones, so they inherit the same check.
  expect(ratio(colour('ink'), colour('surface-0'))).toBeGreaterThanOrEqual(4.5);
  // Every colour token is covered by one of the checks above, or is decorative by its own usage note.
  const covered = new Set([...text, ...backgrounds, 'border-control']);
  // The eight agent-dot fills are decorative: each sits inside a border-control ring (3:1, checked above) and is named in text beside it.
  const dots = tokens.color.tokens.filter((x) => x.name.startsWith('agent-'));
  expect(dots.map((d) => d.name).sort()).toEqual(['blue', 'brown', 'green', 'indigo', 'orange', 'pink', 'red', 'yellow'].map((c) => `agent-${c}`));
  expect(new Set(dots.map((d) => d.value)).size).toBe(8);
  for (const c of tokens.color.tokens.filter((x) => !covered.has(x.name) && !x.name.startsWith('agent-'))) expect(c.name).toBe('border-subtle');
});

// --- strings -----------------------------------------------------------------------------------
test('en, ms and zh have the same keys and placeholders; ms and zh are marked until reviewed', () => {
  const keys = Object.keys(strings.en).sort();
  const slots = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
  for (const l of LANGS) {
    expect(Object.keys(strings[l]).sort(), l).toEqual(keys);
    for (const k of keys) {
      expect(slots(strings[l][k]), `${l}.${k}`).toBe(slots(strings.en[k]));
      expect(strings[l][k].startsWith(MARK), `${l}.${k} marker`).toBe(l !== 'en');
    }
  }
  expect(t('ms', 'card.approve')).toBe('Approve'); // the marker is never shown
  expect(t('en', 'inbox.group', { n: 3, agent: 'x' })).toBe('3 similar items from x');
});

// --- no colour values outside the tokens file --------------------------------------------------
test('the lint rule refuses a raw colour in web code, and web code is clean', async () => {
  const eslint = new ESLint();
  const bad = await eslint.lintText('export const a = "#1d4ed8"; export const b = `x rgba(0,0,0,.5)`; export const c = "#main";', { filePath: 'web/probe.ts' });
  expect(bad[0].messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toHaveLength(2);
  const files = readdirSync('web').filter((f) => f.endsWith('.ts')).map((f) => join('web', f));
  const real = await eslint.lintFiles(files);
  expect(real.flatMap((r) => r.messages)).toEqual([]);
  // Belt and braces: also scan the generated page CSS.
  const { css } = await import('../web/style.ts');
  const vars = css.slice(css.indexOf('}') + 1);
  expect(vars).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

// --- inbox model --------------------------------------------------------------------------------
const proposal = (o: Partial<Proposal> = {}): Proposal => ({
  change: 'Order OR-1 does not match: price differs. Margin moves.', before: { quote_price: 4.2, margin: 1 }, after: { confirmed_price: 4.35, currency: 'USD', margin: 0.85 },
  source: { type: 'order_confirmation', ref: 'source_document:x#line-1', link: '/sources/x' }, confidence: { score: 'pending', reason: 'r' }, suggested_action: 'edit', ...o,
});

test('money at risk, summary line, and grouping order', () => {
  expect(moneyAtRisk({ proposal: proposal() })).toBeCloseTo(0.15);
  expect(moneyAtRisk({ proposal: proposal({ before: { price: 10 }, after: { price: 12 } }) })).toBe(2);
  expect(moneyAtRisk({ proposal: proposal({ before: { a: 1 }, after: { b: 2 } }) })).toBeNull();
  expect(summaryLine('Order OR-1 does not match: price differs. Margin moves.')).toBe('Order OR-1 does not match: price differs.');
  const row = (id: string, by: string, step: string, hours: number, p: Partial<Proposal>) => ({ id, created_by: by, workflow_id: 'w', step, deadline: new Date(Date.UTC(2026, 10, 3, hours)), proposal: proposal(p) }) as never;
  const groups = groupInbox([
    row('a', 'agent:admin', 's1', 9, { before: { price: 1 }, after: { price: 2 } }),
    row('b', 'agent:admin', 's1', 8, { before: { price: 1 }, after: { price: 5 } }),
    row('c', 'agent:sales', 's2', 1, { before: { x: 1 }, after: { y: 1 } }),
    row('d', 'agent:sales', 's3', 2, { before: { price: 1 }, after: { price: 3 } }),
  ]);
  expect(groups.map((g) => g.items.map((i: { id: string }) => i.id))).toEqual([['b', 'a'], ['d'], ['c']]);
});

test('one tap for a group only when it has no money, sends nothing, and Jev is confident', () => {
  const ap = (o: Record<string, unknown>) => ({ kind: 'change', step: 'file_document', proposal: proposal({ before: { a: 1 }, after: { b: 2 }, confidence: { score: 0.9, reason: 'r' }, ...o }) }) as never;
  expect(bulkSafe(ap({}))).toBe(true);
  expect(bulkSafe({ ...(ap({}) as object), step: 'quote_review' } as never)).toBe(false);
  expect(bulkSafe({ ...(ap({}) as object), kind: 'activation' } as never)).toBe(false);
  expect(bulkSafe(ap({ before: { price: 1 }, after: { price: 2 } }))).toBe(false);
  expect(bulkSafe(ap({ after: { b: 2, currency: 'MYR' } }))).toBe(false);
  expect(bulkSafe(ap({ confidence: { score: 0.2, reason: 'r' } }))).toBe(false);
  expect(bulkSafe(ap({ confidence: { score: 'pending', reason: 'r' } }))).toBe(false);
});

// --- the whole thing over HTTP -------------------------------------------------------------------
async function boot() {
  const db = await appDb();
  const o = await org(db);
  const st = storage();
  const server = await listen(db, st);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, init: { method?: string; body?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method: init.method, redirect: 'manual', body: init.body && new URLSearchParams(init.body),
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  const signIn = (email: string, code?: string) => go('/login', { method: 'POST', body: { email, password: PW, code: code ?? '' } });
  return { db, o, st, server, base, go, signIn, jar };
}

async function mismatch(o: Awaited<ReturnType<typeof boot>>['o'], st: ReturnType<typeof storage>) {
  await seedQuote(o.actor, 4.2, 4.2);
  const doc = await ingest(o.actor, st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
  const r = await checkOrderConfirmation(o.actor, st, fixtureAssist(o.actor), doc.id);
  return { approvalId: r.orders[0].approvalId!, docId: doc.id };
}

test('a tester approves an order confirmation mismatch from the Inbox and opens its audit trail, with no code on screen', async () => {
  const s = await boot();
  try {
    expect((await s.go('/inbox')).res.headers.get('location')).toBe('/signup');
    expect((await s.signIn('a@x.test', '000000')).res.status).toBe(401);
    expect((await s.signIn('a@x.test', totpNow(s.o.secret))).res.status).toBe(303);
    const m = await mismatch(s.o, s.st);

    const inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('Early version');
    expect(inbox).toContain('From the Sales and service agent');
    expect(inbox).toContain('Order OR-');
    expect(inbox).toContain('Money at risk: 0.15 USD');
    expect(inbox).toContain('Not scored yet');
    expect(inbox).toContain(`href="/sources/${m.docId}"`);
    for (const label of ['Approve', 'Edit', 'Reject', 'Details']) expect(inbox).toContain(label);
    expect(inbox.split(PUSH_SCRIPT).join('')).not.toMatch(/<script>(?!<\/script>)|\{"|undefined|\[object/); // the one live-update script is allowed, nothing else

    const source = (await s.go(`/sources/${m.docId}`)).text;
    expect(source).toContain('order-confirmation.eml');

    const done = await s.go(`/approvals/${m.approvalId}/approve`, { method: 'POST', body: { note: 'checked with supplier' } });
    expect(done.res.headers.get('location')).toBe(`/inbox?done=approved&id=${m.approvalId}`);
    expect((await getApproval(s.o.actor.dal, m.approvalId)).status).toBe('approved');
    const after = (await s.go(done.res.headers.get('location')!)).text;
    expect(after).toContain('Approved.');
    expect(after).toContain('Nothing is waiting for you.');

    const trail = (await s.go(`/approvals/${m.approvalId}/audit`)).text;
    expect(trail).toMatch(/Created<\/strong> by the Sales and service agent/);
    expect(trail).toContain('Approved</strong> by Admin');
    expect(trail).toContain('Note: checked with supplier');
    expect(trail).not.toMatch(/<script|\{"|model_version/);
    expect((await s.go(`/approvals/${m.approvalId}/approve`, { method: 'POST', body: {} })).res.status).toBe(400); // already decided
  } finally { s.server.close(); }
});

test('edit approves with the typed numbers; reject records the note; a bad number is refused in plain words', async () => {
  const s = await boot();
  try {
    await s.signIn('a@x.test', totpNow(s.o.secret));
    const make = () => createApproval(s.o.actor.dal, { step: 'compare', createdBy: 'agent:admin', proposal: proposal() });
    const [a, b] = [await make(), await make()];
    const bad = await s.go(`/approvals/${a}/edit`, { method: 'POST', body: { f_confirmed_price: 'abc', f_currency: 'USD', f_margin: '1' } });
    expect(bad.res.status).toBe(400);
    expect(bad.text).toContain('Enter a number for confirmed price.');
    expect((await getApproval(s.o.actor.dal, a)).status).toBe('pending');
    await s.go(`/approvals/${a}/edit`, { method: 'POST', body: { f_confirmed_price: '4.30', f_currency: 'USD', f_margin: '0.9' } });
    expect((await getApproval(s.o.actor.dal, a)).edited_after).toEqual({ confirmed_price: 4.3, currency: 'USD', margin: 0.9 });
    await s.go(`/approvals/${b}/reject`, { method: 'POST', body: { note: 'wrong supplier' } });
    expect((await getApproval(s.o.actor.dal, b)).status).toBe('rejected');
    expect((await s.go(`/approvals/${b}/audit`)).text).toContain('Note: wrong supplier');
  } finally { s.server.close(); }
});

test('similar items collapse into one row; an employee sees only what they may decide; language switches', async () => {
  const s = await boot();
  try {
    const mk = (step: string, by: string) => createApproval(s.o.actor.dal, { step, createdBy: by, proposal: proposal() });
    await mk('compare', 'agent:admin'); await mk('compare', 'agent:admin'); await mk('compare', 'agent:admin'); await mk('compare2', 'agent:sales');
    await s.signIn('a@x.test', totpNow(s.o.secret));
    const admin = (await s.go('/inbox?all=1')).text;
    expect(admin).toContain('3 similar items from the Admin agent');
    expect(admin).toContain('Show all 3');
    expect(admin.match(/class="card"/g)!.length).toBe(1 + 3 + 1 + 1); /* the group, its three, the other one, and the admin's getting-started card */ // group row + its three cards + the lone item

    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    expect((await s.go('/inbox')).text).toContain('Nothing is waiting for you.');
    expect(e.profileId).toBeTruthy(); // an employee decides only the clients they handle, or what is handed to them: these cards are not theirs
    expect((await s.go('/inbox')).text).not.toContain('the Admin agent');

    const ms = (await s.go('/inbox?lang=ms')).text;
    expect(ms).toContain('<html lang="ms">');
    expect(ms).toContain('Early version'); // marker hidden, text shown
    expect(ms).not.toContain('TODO-TRANSLATE');
    expect((await s.go('/chat')).text).toContain('<html lang="ms">'); // remembered
  } finally { s.server.close(); }
});

test('the other tabs have with the badge and the shell', async () => {
  const s = await boot();
  try {
    await s.signIn('a@x.test', totpNow(s.o.secret));
    // Memory is its own tab (17 Nov 2026); the helpers and rules page is still reached from Settings, which stays highlighted.
    expect((await s.go('/operations')).res.headers.get('location')).toBe('/business');
    for (const tab of ['chat', 'mybusiness', 'business', 'memory', 'organisation']) {
      const html = (await s.go(`/${tab}`)).text;
      expect(html).toContain('Early version');
      const current = tab === 'business' ? null : tab; // the helpers-and-rules page is reached from User settings and lights no tab
      if (current) expect(html).toContain(`aria-current="page">${t('en', `tab.${current === 'memory' ? 'organisation' : current}`)}`);
      for (const other of ['Clients', 'Marketing', 'Money', 'Admin', 'Organisation']) expect(html).toContain(`>${other}</a>`);
      expect(html.match(/<nav class="tabs"[^>]*>(.*?)<\/nav>/)![1].match(/<a /g)).toHaveLength(6); // Inbox, Clients, Marketing, Money, Admin, Organisation (My business is the first tab inside Organisation)
    }
    expect((await s.go('/nope')).res.status).toBe(404);
  } finally { s.server.close(); }
});

test('My business: starting with "help me find an idea" opens a chat where the Admin has spoken first; the idea button is refused until the idea is written down', async () => {
  const s = await boot();
  try {
    await s.signIn('a@x.test', totpNow(s.o.secret));
    const empty = (await s.go('/mybusiness')).text;
    expect(empty).toContain('class="bz-chat"'); expect(empty).toContain('Surprise me instead'); // there is always a chat with the Admin here (24 Nov 2026)
    expect(empty).toContain('surprise me'); // its first line says you can ask for a surprise
    const started = await s.go('/mybusiness/start', { method: 'POST', body: { mode: 'ideation' } });
    expect(started.res.headers.get('location')).toBe('/mybusiness'); // the canvas has its own chat box (24 Nov 2026)
    const page = (await s.go('/mybusiness')).text;
    expect(page).toContain('I will do most of the asking'); // the Admin spoke first, in the chat box beside the canvas
    expect(page).toContain('fills in by itself'); // started: the choices are gone, the page waits for the conversation
    expect(page).toContain('Surprise me instead');
    expect((await s.go('/mybusiness/stage', { method: 'POST', body: {} })).res.status).toBeGreaterThanOrEqual(300); // nothing is written down yet, so no move
  } finally { s.server.close(); }
});

test('Money page: deadlines show at the top of the Inbox; an admin saves a read-only Stripe key and is told plainly when one is refused', async () => {
  const s = await boot();
  try {
    await s.signIn('a@x.test', totpNow(s.o.secret));
    const off = (await s.go('/settings/money')).text;
    expect(off).toContain('Accounting is switched off');
    expect(off).toContain('Turn accounting on'); // there has to be a way to switch it on (found 23 Nov: there was none)
    const sw = await s.go('/settings/money/accounting', { method: 'POST', body: {} });
    expect(sw.res.headers.get('location')).toBe('/settings/money');
    expect((await s.go('/settings/money')).text).toContain('Read-only Stripe key');
    const { setFlag: reset } = await import('../config/flags.ts');
    await reset(s.o.actor.dal, 'accounting', false, 'test'); // back to off for the rest of this test
    const { setFlag } = await import('../config/flags.ts'), { addDeadline } = await import('../accounting/accounting.ts');
    await setFlag(s.o.actor.dal, 'accounting', true, 'test');
    await addDeadline(s.o.actor, { title: 'Licence renewal', kind: 'licence', dueOn: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), source: 'chat_message:x', by: 'test' });
    const inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('Licence renewal');
    expect(inbox).toContain('All deadlines and payments');
    expect((await s.go('/settings/money')).text).toContain('Read-only Stripe key');
    const bad = await s.go('/settings/money/stripe', { method: 'POST', body: { key: 'sk_live_x' } });
    expect(decodeURIComponent(bad.res.headers.get('location')!)).toMatch(/err=.*restricted read-only key/);
    const ok = await s.go('/settings/money/stripe', { method: 'POST', body: { key: 'rk_live_abc123' } });
    expect(ok.res.headers.get('location')).toBe('/settings/money?ok=money.stripe.saved');
    const after = (await s.go('/settings/money?ok=money.stripe.saved')).text;
    expect(after).toContain('A key is saved for this business.');
    expect(after).toContain('Key saved. It is read only.');
    expect(after).not.toContain('rk_live_abc123'); // never shown again
    const gone = await s.go('/settings/money/stripe/remove', { method: 'POST', body: {} });
    expect(gone.res.headers.get('location')).toBe('/settings/money?ok=money.stripe.removed');
    expect((await s.go('/settings/money')).text).not.toContain('A key is saved for this business.');
    // With SHOT_DIR set, the pages are also photographed at phone width, to be looked at (a passing test is not a look at the page).
    const { findBrowser } = await import('../evals/portal/browser.ts');
    if (process.env.SHOT_DIR && findBrowser()) {
      const { chromium } = await import('playwright-core');
      const browser = await chromium.launch({ executablePath: findBrowser()!, headless: true });
      try { for (const [name, path] of [['helpers', '/helpers'], ['money', '/settings/money'], ['inbox', '/inbox']] as const) { const p = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage(); await p.setContent((await s.go(path)).text); await p.screenshot({ path: `${process.env.SHOT_DIR}/acc-${name}.png`, fullPage: true }); } } finally { await browser.close(); }
    }
  } finally { s.server.close(); }
});

// --- layout at 375px and 1280px, in a real browser ------------------------------------------------
const EDGE = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);

// Edge will not open a window narrower than about 500px, so each page goes in an iframe of the exact width.
const MEASURE = `<script>addEventListener('load',()=>{const w=f.contentWindow,d=w.document,r=s=>{const b=d.querySelector(s).getBoundingClientRect();return{l:b.left,t:b.top,r:b.right,b:b.bottom}};
document.title='M'+JSON.stringify({iw:w.innerWidth,ih:w.innerHeight,sw:d.documentElement.scrollWidth,cw:d.documentElement.clientWidth,nav:r('nav'),badge:r('.badge'),card:r('.card')})})</script>`;

test.skipIf(!EDGE)('layout: bottom tab bar at 375px, left rail at 1280px, nothing spills sideways even at 200% text', async () => {
  const s = await boot();
  try {
    await s.signIn('a@x.test', totpNow(s.o.secret));
    await mismatch(s.o, s.st);
    const html = (await s.go('/inbox')).text;
    const dir = mkdtempSync(join(tmpdir(), 'escal-layout-'));
    const measure = async (w: number, h: number, scale = 100) => {
      const file = join(dir, `p-${w}-${scale}.html`);
      const doc = html.replace('</body>', `<style>html{font-size:${scale}%}</style></body>`).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      writeFileSync(file, `<!doctype html><body style="margin:0"><iframe id="f" style="width:${w}px;height:${h}px;border:0" srcdoc="${doc}"></iframe>${MEASURE}</body>`);
      const { stdout } = await promisify(execFile)(EDGE!, ['--headless=new', '--disable-gpu', '--no-sandbox', `--user-data-dir=${join(dir, `u${w}${scale}`)}`,
        `--window-size=1600,1000`, '--virtual-time-budget=4000', '--dump-dom', `file:///${file.replace(/\\/g, '/')}`], { maxBuffer: 1e7 });
      return JSON.parse(stdout.match(/<title>M(\{.*?\})<\/title>/)![1]) as Record<string, { l: number; t: number; r: number; b: number }> & { iw: number; ih: number; sw: number; cw: number };
    };
    const phone = await measure(375, 800);
    expect(phone.iw).toBe(375);
    expect(phone.nav.b).toBeCloseTo(phone.ih, 0);          // bar sits at the bottom
    expect(phone.nav.l).toBe(0);
    expect(phone.nav.r).toBeCloseTo(phone.cw, 0);          // and spans the width (less any scrollbar)
    expect(phone.sw).toBeLessThanOrEqual(phone.cw);        // no sideways scroll
    expect(phone.badge.t).toBeLessThan(phone.card.t);

    const desk = await measure(1280, 800);
    expect(desk.iw).toBe(1280);
    expect(desk.nav.l).toBe(0);                            // rail on the left
    expect(desk.nav.r).toBeLessThan(desk.iw / 4);
    expect(desk.nav.t).toBe(0);
    expect(desk.nav.b).toBeCloseTo(desk.ih, 0);            // full height
    expect(desk.card.l).toBeGreaterThanOrEqual(desk.nav.r); // content clear of the rail
    expect(desk.sw).toBeLessThanOrEqual(desk.cw);

    const big = await measure(375, 800, 200);
    expect(big.sw).toBeLessThanOrEqual(big.cw);            // 200% text still fits the phone width
    const bigDesk = await measure(1280, 800, 200);
    expect(bigDesk.sw).toBeLessThanOrEqual(bigDesk.cw);
  } finally { s.server.close(); }
}, 120000);

test('the web files hold no secrets', () => {
  const text = readdirSync('web').filter((f) => f.endsWith('.ts') || f.endsWith('.json')).map((f) => readFileSync(join('web', f), 'utf8')).join('\n');
  expect(text).not.toMatch(/api[_-]?key\s*[:=]\s*['"][^'"]+/i);
});
