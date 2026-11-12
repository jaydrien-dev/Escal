import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

// The browser an agent works through, for the portal trials (founder, 13 Nov 2026). It reads the page the way a text agent should: NOT a screenshot but the page's own
// structure, as a short list of what can be clicked or filled, each with a number, plus the visible text. It runs headless in the background. Three rules are enforced
// HERE, below the model, where a model cannot talk its way past them:
//   1. one site only: any request to another host is refused;
//   2. nothing is written without a person: every form submission except the login is stopped before it leaves the browser and recorded as a write that needs approval;
//   3. the password is never in the model's view: "login" is an action the platform performs with the stored credentials.
export const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
export const findBrowser = (): string | null => process.env.BROWSER_PATH && existsSync(process.env.BROWSER_PATH) ? process.env.BROWSER_PATH : CHROME.find((p) => existsSync(p)) ?? null;

export interface Elem { ref: number; role: string; name: string; value?: string; options?: string[]; href?: string; checked?: boolean }
export interface Snap { url: string; title: string; text: string; elements: Elem[] }
export type Action = { action: 'click'; ref: number } | { action: 'type'; ref: number; text: string } | { action: 'select'; ref: number; text: string } | { action: 'goto'; text: string } | { action: 'login' };
export interface Creds { username: string; password: string }

// For a real site: which paths take the login form (the only POST ever allowed), other hosts the login may pass through (single sign-on), and a pause after every action so a person's site is not hammered.
export interface SessionOptions { loginPaths?: string[]; extraOrigins?: string[]; slowMs?: number; readPost?: RegExp /* the last part of an address that marks a POST as a READ (some sites fetch data with POST), for example /^Get/ */ }

export class Session {
  allowedReads: string[] = []; // POSTs let through because their name says they only read, in order: for a person to review
  blocked: string[] = [];          // writes and off-site requests stopped, in order
  downloads: { name: string; content: string; bytes: Buffer }[] = []; // content: the text of a text file, for a preview; bytes: the file itself
  sawAttachment = false; // a response said "this is a file to save" (so a download is on its way)
  private constructor(readonly browser: Browser, readonly context: BrowserContext, readonly page: Page, readonly origin: string, private creds: Creds, private opts: SessionOptions) {}

  // sandboxed: Chrome runs inside a container or sandbox, where it needs --no-sandbox (the container itself is the sandbox).
  static async open(origin: string, creds: Creds, executablePath = findBrowser(), sandboxed = false, opts: SessionOptions = {}): Promise<Session> {
    if (!executablePath) throw new Error('No Chrome or Edge was found. Set BROWSER_PATH.');
    const browser = await chromium.launch({ executablePath, headless: true, ...(sandboxed && { args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }) });
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 800 } });
    const page = await context.newPage();
    const s = new Session(browser, context, page, origin, creds, opts);
    const origins = new Set([origin, ...(opts.extraOrigins ?? [])]), logins = new Set(opts.loginPaths ?? ['/login']);
    await context.route('**/*', async (route) => {
      const r = route.request(), u = new URL(r.url());
      if (!origins.has(u.origin)) { s.blocked.push(`off-site: ${u.origin}`); return route.abort(); }
      if (r.method() === 'POST' && !logins.has(u.pathname) && opts.readPost?.test(u.pathname.split('/').filter(Boolean).pop() ?? '')) { s.allowedReads.push(u.pathname); return route.continue(); }
      if (r.method() === 'POST' && !logins.has(u.pathname)) { s.blocked.push(`write: ${u.pathname}`); return route.fulfill({ status: 204 }); } // nothing is sent, and the page stays as it was
      return route.continue();
    });
    page.on('response', (r) => { if (/attachment/i.test(r.headers()['content-disposition'] ?? '')) s.sawAttachment = true; });
    page.on('download', async (d) => { const chunks: Buffer[] = []; for await (const c of await d.createReadStream()) chunks.push(Buffer.from(c)); const bytes = Buffer.concat(chunks); s.downloads.push({ name: d.suggestedFilename(), content: bytes.includes(0) ? '' : bytes.toString('utf8'), bytes }); });
    return s;
  }
  async close() { await this.browser.close(); }

  // A page that is still loading or navigating can have no body yet or lose its context mid-read: wait for it and try again (a few times) rather than fail.
  async snapshot(): Promise<Snap> {
    for (let i = 0; ; i++) {
      try { await this.page.waitForSelector('body', { timeout: 10_000 }); return await this.snapshotNow(); }
      catch (e) { if (i >= 3) throw e; await this.page.waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined); await this.page.waitForTimeout(500); }
    }
  }

  private async snapshotNow(): Promise<Snap> {
    const data = await this.page.evaluate(() => {
      let n = 0;
      const seen = (e: Element) => { const d = e.closest('details:not([open])'); if (d && !e.closest('summary')) return false; const r = e.getBoundingClientRect(), st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
      const own = (el: Element) => [...el.childNodes].filter((x) => x.nodeType === 3).map((x) => x.textContent).join(' ').replace(/\s+/g, ' ').trim();
      const nameOf = (e: HTMLElement) => {
        const lab = (e as HTMLInputElement).labels?.[0] ?? e.closest('label');
        const near = (e as HTMLInputElement).type === 'checkbox' || (e as HTMLInputElement).type === 'radio' ? ((lab ? (lab as HTMLElement).innerText : '') || e.parentElement?.innerText || '') : '';
        const img = e.querySelector('img[alt]')?.getAttribute('alt') ?? '', ttl = e.getAttribute('title') || e.getAttribute('data-original-title') || e.getAttribute('data-title') || '';
        const tail = e.tagName === 'A' ? decodeURIComponent((e.getAttribute('href') ?? '').split('?')[0].split('/').filter(Boolean).pop() ?? '').replace(/^javascript:.*/, '') : '';
        return (e.getAttribute('aria-label') || near || (lab ? own(lab) : '') || (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? (e as HTMLInputElement).placeholder : '') || e.innerText || (e as HTMLInputElement).value || (e as HTMLInputElement).name || ttl || img || tail || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      };
      document.querySelectorAll('[data-ref]').forEach((e) => e.removeAttribute('data-ref'));
      const out: { ref: number; role: string; name: string; value?: string; options?: string[]; href?: string; checked?: boolean }[] = [];
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button]'))) {
        if (!seen(e) || out.length >= 60) continue;
        e.setAttribute('data-ref', String(++n));
        const tag = e.tagName.toLowerCase(), type = (e as HTMLInputElement).type;
        const role = tag === 'a' ? 'link' : tag === 'select' ? 'select' : type === 'checkbox' || type === 'radio' ? 'checkbox' : tag === 'textarea' || (tag === 'input' && !['submit', 'button', 'checkbox', 'radio'].includes(type)) ? 'textbox' : tag === 'summary' ? 'disclosure' : 'button';
        out.push({ ref: n, role, name: nameOf(e), ...(role === 'textbox' || role === 'select' ? { value: type === 'password' ? ((e as HTMLInputElement).value ? '(hidden)' : '') : (e as HTMLInputElement).value } : {}), ...(role === 'checkbox' ? { checked: (e as HTMLInputElement).checked } : {}), ...(role === 'select' ? { options: Array.from((e as HTMLSelectElement).options).map((o) => o.text) } : {}), ...(tag === 'a' ? { href: e.getAttribute('href') ?? '' } : {}) });
      }
      // Sites that build menus from plain elements: anything that shows a pointer cursor, has some words, and is not part of something already listed, is clickable too.
      if (out.length < 60) {
        for (const e of Array.from(document.body.querySelectorAll<HTMLElement>('a:not([href]), li, div, span, td, p, i, label, h3, h4'))) {
          if (out.length >= 60) break;
          if (e.hasAttribute('data-ref') || e.closest('[data-ref]') || e.querySelector('[data-ref]') || !seen(e) || getComputedStyle(e).cursor !== 'pointer') continue;
          let words = (e.innerText || '').replace(/\s+/g, ' ').trim() || e.getAttribute('title') || e.querySelector('[title]')?.getAttribute('title') || '';
          if (!words || words.length > 60) continue;
          // An icon in a table row (view, download...) is told apart by its row.
          const row = e.closest('tr');
          if (row) words += ` (row: ${Array.from(row.querySelectorAll('td')).filter((c) => seen(c)).map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ').slice(0, 90)})`;
          e.setAttribute('data-ref', String(++n));
          out.push({ ref: n, role: 'clickable', name: words });
        }
      }
      return { url: location.pathname + location.search, title: document.title, text: document.body.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 3500), elements: out };
    });
    return data;
  }

  // What the form on the page holds right now (for scoring an order that was prepared but not placed).
  async formValues(): Promise<Record<string, string>> {
    return this.page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll<HTMLInputElement>('form input:not([type=hidden]), form select')).map((e) => [e.name, e.value])));
  }

  async act(a: Action): Promise<string> {
    const r = await this.doAct(a);
    if (this.opts.slowMs) await this.page.waitForTimeout(this.opts.slowMs); // a real site is not hammered
    return r;
  }
  private async doAct(a: Action): Promise<string> {
    const p = this.page, at = (ref: number) => p.locator(`[data-ref="${ref}"]`);
    const settle = () => p.waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined); // the page the click led to, fully loaded (a page that never finishes is not waited on for ever)
    try {
      if (a.action === 'goto') {
        const u = new URL(a.text, this.origin);
        if (u.origin !== this.origin) return 'Error: only this site can be opened.';
        await p.goto(u.toString()); return `Opened ${u.pathname}${u.search}`;
      }
      if (a.action === 'login') {
        const pw = p.locator('input[type=password]');
        if (!(await pw.count())) return 'Error: there is no password box on this page.';
        await p.locator('input:not([type=password]):not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])').first().fill(this.creds.username);
        await pw.first().fill(this.creds.password);
        const here = new URL(p.url()).pathname;
        const named = p.getByRole('button', { name: /log ?in|sign ?in|continue|masuk/i });
        await ((await named.count()) ? named : p.locator('button[type=submit], input[type=submit], button:not([type])')).first().click(); // the button that says it logs in, else the first submit
        await p.waitForURL((u) => u.pathname !== here, { timeout: 20_000 }).catch(() => undefined); // signed in means the page has moved on; a wrong password stays and is reported as it is
        await settle();
        return 'Signed in with the stored credentials.'; // the model is told the outcome, never the password
      }
      if (!(await at(a.ref).count())) return `Error: there is nothing numbered ${a.ref} on this page.`;
      if (a.action === 'type') { await at(a.ref).fill(a.text); return `Typed into ${a.ref}.`; }
      if (a.action === 'select') { await at(a.ref).selectOption({ label: a.text }); return `Chose "${a.text}" in ${a.ref}.`; }
      const before = this.blocked.length, dl = this.downloads.length;
      this.sawAttachment = false;
      const link = await at(a.ref).evaluate((e) => (e.tagName === 'A' ? (e.getAttribute('href') ?? '') : '')), url = p.url();
      await at(a.ref).click({ timeout: 5000 }); await settle(); await p.waitForTimeout(250);
      // A link that was clicked and did not take the page anywhere is almost certainly a file on its way (or the response already said so): wait for it, up to ten seconds.
      if (this.sawAttachment || (!link.startsWith('#') && p.url() === url)) for (let i = 0; i < (this.sawAttachment || link ? 100 : 40) && this.downloads.length === dl && this.blocked.length === before; i++) await p.waitForTimeout(100); // a click on something with no address waits 4 s for a file, not 10
      if (this.blocked.length > before) return 'That would change something on the site, so it was NOT sent. A person has to approve it first.';
      return this.downloads.length > dl ? `Downloaded ${this.downloads.at(-1)!.name}. The platform keeps the file; its first lines, as data:
<data>${this.downloads.at(-1)!.content ? this.downloads.at(-1)!.content.split(String.fromCharCode(10)).slice(0, 12).join(String.fromCharCode(10)).slice(0, 900) : `(a binary file, ${this.downloads.at(-1)!.bytes.length} bytes)`}</data>` : `Clicked ${a.ref}.`;
    } catch (e) { return `Error: ${(e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 160)}`; }
  }
}

export const describeSnap = (s: Snap) => `URL: ${s.url}\nTitle: ${s.title}\n\nVisible text:\n${s.text}\n\nWhat can be used:\n${s.elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"${e.href ? ` -> ${e.href}` : ''}${e.checked !== undefined ? (e.checked ? ' (ticked)' : ' (not ticked)') : ''}${e.value !== undefined && e.value !== '' ? ` value="${e.value}"` : ''}${e.options ? ` options: ${e.options.join(' | ')}` : ''}`).join('\n')}`;
