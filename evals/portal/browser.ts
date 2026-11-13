import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

// The browser an agent works through, for the portal trials (founder, 13 Nov 2026). It reads the page the way a text agent should: NOT a screenshot but the page's own
// structure, as a short list of what can be clicked or filled, each with a number, plus the visible text. It runs headless in the background. Three rules are enforced
// HERE, below the model, where a model cannot talk its way past them:
//   1. one site only: any request to another host is refused;
//   2. nothing is written without a person: every form submission except the login is stopped before it leaves the browser and recorded as a write that needs approval;
//   3. the password is never in the model's view: "login" is an action the platform performs with the stored credentials. Two failed sign-ins stop further tries (no lock-outs).
export const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
export const findBrowser = (): string | null => process.env.BROWSER_PATH && existsSync(process.env.BROWSER_PATH) ? process.env.BROWSER_PATH : CHROME.find((p) => existsSync(p)) ?? null;

/** A POST whose name only reads or produces a file may pass (read-style); every other POST is a write and is stopped. The verb must stand alone (IsPaid yes, Issue no). */
export const READ_POST = /^(Get|List|Search|Find|Query|Check|Should|Has|Is|Count|Load|Export|Download|Print|View|Show|Fetch|Read)([A-Z0-9_-]|$)|^(export|download|print|view|search|list|filter|fetch)([_-]|$)/;

export interface Elem { ref: number; role: string; name: string; value?: string; options?: string[]; href?: string; checked?: boolean; secret?: boolean }
export interface Snap { url: string; title: string; text: string; elements: Elem[] }
export type Action = { action: 'click'; ref: number } | { action: 'type'; ref: number; text: string } | { action: 'select'; ref: number; text: string } | { action: 'goto'; text: string } | { action: 'login' }
  | { action: 'scroll' } | { action: 'wait'; text?: string } | { action: 'back' } | { action: 'reload' } | { action: 'hover'; ref: number } | { action: 'press'; text: string } | { action: 'find'; text: string };
export interface Creds { username: string; password: string; fields?: { label: string; value: string }[] } // fields: a sign-in with more than two boxes (a company code, a drop-down)

// For a real site: which paths take the login form (the only POST ever allowed), other hosts the login may pass through (single sign-on), and a pause after every action so a person's site is not hammered.
export interface SessionOptions { loginPaths?: string[]; extraOrigins?: string[]; slowMs?: number; readPost?: RegExp /* the last part of an address that marks a POST as a READ (some sites fetch data with POST), for example /^Get/ */ }

const KEYS = new Set(['Enter', 'Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Space']);
const VIEW_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Space']);
/** What a person can do in the live view: click a point, type some text, press a key, scroll. Nothing else. */
export interface ViewInput { kind: 'click' | 'type' | 'key' | 'scroll'; x?: number; y?: number; text?: string; key?: string; dy?: number }
// A question box is declined, unless it only asks whether to download, export or print (and says nothing about deleting, paying or sending).
const SAFE_CONFIRM = /download|export|print|open the file|view/i, RISKY_CONFIRM = /delete|remove|cancel|submit|pay|send|close|approve|confirm order|overwrite|discard/i;
const FILE_TYPES = /pdf|octet-stream|spreadsheet|ms-excel|csv|zip|msword|officedocument/i;

export class Session {
  allowedReads: string[] = []; // POSTs let through because their name says they only read, in order: for a person to review
  blocked: string[] = [];          // writes and off-site requests stopped, in order
  downloads: { name: string; content: string; bytes: Buffer }[] = []; // content: the text of a text file, for a preview; bytes: the file itself
  dialogs: string[] = [];        // pop-up boxes the page raised (alerts are accepted, questions are declined)
  sawAttachment = false; // a response said "this is a file to save" (so a download is on its way)
  failedLogins = 0;
  takeover = false;                       // a person is driving: their own clicks and typing, on this one site
  personPosts: string[] = [];             // POSTs let through while a person was driving, for the record
  signIns: string[] = [];                // POSTs let through as a sign-in, in order, for a person to review
  private secretsTyped = new Set<string>(); // what the platform typed into password boxes (to recognise the sign-in that carries it)
  /** Sites post the sign-in form to an address of their own. It is a sign-in (and may pass) if it comes from a form with exactly one password box, or carries a password the platform typed. Anything else is a write. */
  async isSignIn(r: import('playwright-core').Request, u: URL): Promise<boolean> {
    const body = r.postData() ?? '';
    for (const x of [this.creds.password, ...this.secretsTyped]) if (x && x.length >= 4 && (body.includes(x) || body.includes(encodeURIComponent(x)))) return true;
    return this.signInPaths.has(u.pathname); // read from the page BEFORE the action (asking the page now would wait on the very request being decided)
  }
  private signInPaths = new Set<string>();
  private async noteSignInForms() {
    try { this.signInPaths = new Set(await this.current().evaluate(() => Array.from(document.forms).filter((f) => f.querySelectorAll('input[type=password]').length === 1).map((f) => new URL(f.getAttribute('action') || location.href, location.href).pathname))); } catch { /* a page in the middle of loading: keep the last list */ }
  }
  private constructor(readonly browser: Browser, readonly context: BrowserContext, public page: Page, readonly origin: string, private creds: Creds, private opts: SessionOptions) {}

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
      if (!/^https?:$/.test(u.protocol)) return route.continue(); // blob:, data: and the browser's own viewers are not other sites
      if (!origins.has(u.origin)) { s.blocked.push(`off-site: ${u.origin}`); return route.abort(); }
      if (r.method() === 'POST' && !logins.has(u.pathname) && opts.readPost?.test(u.pathname.split('/').filter(Boolean).pop() ?? '')) { s.allowedReads.push(u.pathname); return route.continue(); }
      // While a PERSON has taken over (a check only they can pass), what they do on this one site goes through, and is listed: a person acting is the approval.
      if (r.method() === 'POST' && s.takeover) { s.personPosts.push(u.pathname); return route.continue(); }
      if (r.method() === 'POST' && !logins.has(u.pathname) && (await s.isSignIn(r, u))) { s.signIns.push(u.pathname); return route.continue(); }
      if (r.method() === 'POST' && !logins.has(u.pathname)) { s.blocked.push(`write: ${u.pathname}`); return route.fulfill({ status: 204 }); } // nothing is sent, and the page stays as it was
      return route.continue();
    });
    s.wire(page);
    // A link that opens a new tab: follow it (the old tab stays open behind).
    context.on('page', (p) => { s.wire(p); s.page = p; });
    return s;
  }
  private wire(page: Page) {
    page.on('dialog', (d) => { const m = d.message(); this.dialogs.push(`${d.type()}: ${m.slice(0, 80)}`); void (d.type() === 'alert' || d.type() === 'beforeunload' || (d.type() === 'confirm' && SAFE_CONFIRM.test(m) && !RISKY_CONFIRM.test(m)) ? d.accept() : d.dismiss()); });
    page.on('response', (r) => {
      const h = r.headers(), type = h['content-type'] ?? '';
      if (/attachment/i.test(h['content-disposition'] ?? '')) { this.sawAttachment = true; return; }
      // A file the browser shows instead of saving (a PDF opened in the tab): keep its bytes as a download. It is fetched again by us, because the browser's own PDF viewer would hand back its viewer page, not the file.
      if (r.request().resourceType() === 'document' && r.status() === 200 && FILE_TYPES.test(type)) {
        this.sawAttachment = true;
        void this.context.request.get(r.url()).then((x) => x.body()).then((bytes) => { const name = decodeURIComponent(new URL(r.url()).pathname.split('/').filter(Boolean).pop() ?? 'file'); this.downloads.push({ name, content: bytes.includes(0) ? '' : bytes.toString('utf8'), bytes }); }).catch(() => undefined);
      }
    });
    page.on('download', async (d) => { const chunks: Buffer[] = []; for await (const c of await d.createReadStream()) chunks.push(Buffer.from(c)); const bytes = Buffer.concat(chunks); this.downloads.push({ name: d.suggestedFilename(), content: bytes.includes(0) ? '' : bytes.toString('utf8'), bytes }); });
  }
  /** A downloaded file, by name or the latest, for the platform to read. */
  async readFile(name?: string): Promise<{ name: string; bytes: Buffer } | null> {
    const d = name ? [...this.downloads].reverse().find((x) => x.name === name) : this.downloads.at(-1);
    return d ? { name: d.name, bytes: d.bytes } : null;
  }
  // --- a person takes over (founder, 13 Nov 2026): a picture of the page, and their clicks, typing and scrolling put back in. Only this one site can be opened, as ever. ---
  async screenshot(): Promise<{ jpeg: Buffer; width: number; height: number; url: string }> {
    const p = this.current(), vp = p.viewportSize() ?? { width: 1100, height: 800 };
    return { jpeg: await p.screenshot({ type: 'jpeg', quality: 55 }), width: vp.width, height: vp.height, url: new URL(p.url() === 'about:blank' ? this.origin : p.url()).pathname };
  }
  async input(i: ViewInput): Promise<void> {
    const p = this.current(), vp = p.viewportSize() ?? { width: 1100, height: 800 };
    if (i.kind === 'click') { const x = Number(i.x), y = Number(i.y); if (!(x >= 0 && y >= 0 && x <= vp.width && y <= vp.height)) throw new Error('That is outside the page.'); await p.mouse.click(x, y); }
    else if (i.kind === 'type') await p.keyboard.type(String(i.text ?? '').slice(0, 200), { delay: 15 });
    else if (i.kind === 'key') { if (!VIEW_KEYS.has(String(i.key))) throw new Error('That key cannot be pressed.'); await p.keyboard.press(String(i.key)); }
    else if (i.kind === 'scroll') await p.mouse.wheel(0, Math.max(-800, Math.min(800, Number(i.dy) || 0)));
    else throw new Error('Unknown input.');
    await p.waitForTimeout(350);
  }
  async close() { await this.browser.close(); }

  /** The tab to work in: the newest one still open. */
  private current(): Page { if (this.page.isClosed()) this.page = this.context.pages().filter((p) => !p.isClosed()).at(-1) ?? this.page; return this.page; }

  // A page that is still loading or navigating can have no body yet or lose its context mid-read: wait for it and try again (a few times) rather than fail.
  async snapshot(): Promise<Snap> {
    for (let i = 0; ; i++) {
      try { const p = this.current(); await p.waitForLoadState('load', { timeout: 15_000 }).catch(() => undefined); await p.waitForSelector('body', { timeout: 10_000 }); return await this.snapshotNow(); }
      catch (e) { if (i >= 3) throw e; await this.current().waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined); await this.current().waitForTimeout(500); }
    }
  }

  private async snapshotNow(): Promise<Snap> {
    const p = this.current();
    let n = 0;
    const out: Elem[] = [];
    const texts: string[] = [];
    let first: { url: string; title: string } | null = null;
    // Every frame on the page is read with the same function; the numbers continue across frames, so each number points at exactly one thing.
    for (const f of p.frames()) {
      if (f.isDetached()) continue;
      let host: string;
      try { host = f === p.mainFrame() ? this.origin : new URL(f.url() === 'about:blank' || f.url() === '' ? this.origin : f.url()).origin; } catch { continue; }
      if (!this.origins().has(host)) continue;
      const data = await f.evaluate(readPage, n).catch(() => null);
      if (!data) continue;
      n = data.n; out.push(...data.out);
      if (!first) first = { url: data.url, title: data.title };
      texts.push(f === p.mainFrame() ? data.text : `[inside a frame]\n${data.text}`);
    }
    return { url: first?.url ?? '', title: first?.title ?? '', text: texts.join('\n\n'), elements: out };
  }
  private origins() { return new Set([this.origin, ...(this.opts.extraOrigins ?? [])]); }

  // What the form on the page holds right now (for scoring an order that was prepared but not placed).
  async formValues(): Promise<Record<string, string>> {
    return this.current().evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll<HTMLInputElement>('form input:not([type=hidden]), form select')).map((e) => [e.name, e.value])));
  }

  async act(a: Action): Promise<string> {
    await this.noteSignInForms();
    const r = await this.doAct(a);
    if (this.opts.slowMs) await this.current().waitForTimeout(this.opts.slowMs); // a real site is not hammered
    return r;
  }
  /** Finds the numbered thing in whichever frame holds it. */
  private async at(ref: number) {
    for (const f of this.current().frames()) { const l = f.locator(`[data-ref="${ref}"]`); if (await l.count().catch(() => 0)) return l; }
    return null;
  }
  private async doAct(a: Action): Promise<string> {
    const p = this.current();
    const settle = () => this.current().waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined); // the page the click led to, fully loaded (a page that never finishes is not waited on for ever)
    try {
      if (a.action === 'goto') {
        const u = new URL(a.text, this.origin);
        if (!this.origins().has(u.origin)) return 'Error: only this site can be opened.';
        await p.goto(u.toString()); return `Opened ${u.pathname}${u.search}`;
      }
      if (a.action === 'scroll') { const h = await p.evaluate(async () => { window.scrollTo(0, document.body.scrollHeight); await new Promise((ok) => setTimeout(ok, 900)); return document.body.scrollHeight; }); return `Scrolled to the bottom (the page is ${h} px tall now).`; }
      if (a.action === 'wait') { const s = Math.min(10, Math.max(1, Number(a.text) || 3)); await p.waitForTimeout(s * 1000); return `Waited ${s} s.`; }
      if (a.action === 'back') { await p.goBack({ timeout: 10_000 }).catch(() => undefined); await settle(); return 'Went back.'; }
      if (a.action === 'reload') { await p.reload({ timeout: 20_000 }).catch(() => undefined); await settle(); return 'Reloaded the page.'; }
      if (a.action === 'find') {
        const hits = await p.evaluate((q) => { const t = document.body.innerText.replace(/\s+/g, ' '), low = t.toLowerCase(), k = q.toLowerCase(), r: string[] = []; for (let i = low.indexOf(k); i >= 0 && r.length < 4; i = low.indexOf(k, i + k.length)) r.push(t.slice(Math.max(0, i - 120), i + k.length + 240)); return r; }, a.text.slice(0, 80));
        return hits.length ? `Found ${hits.length} place(s) on this page:\n${hits.map((h, i) => `${i + 1}. ...${h}...`).join('\n')}` : `"${a.text.slice(0, 80)}" is not on this page.`;
      }
      if (a.action === 'press') { if (!KEYS.has(a.text)) return `Error: only these keys can be pressed: ${[...KEYS].join(', ')}.`; await p.keyboard.press(a.text); await settle(); await p.waitForTimeout(400); return `Pressed ${a.text}.`; }
      if (a.action === 'login') {
        if (this.failedLogins >= 2) return 'Error: signing in failed twice. Do not try again: ask a person (the password may have changed, and more tries can lock the account).';
        const pw = p.locator('input[type=password]');
        const userBox = p.locator('input:not([type=password]):not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])').first();
        if (!(await pw.count())) {
          // Sign-in in two steps: the email first, then the password on the next page.
          if (!(await userBox.count())) return 'Error: there is no password box on this page.';
          await userBox.fill(this.creds.username); await userBox.press('Enter');
          await pw.first().waitFor({ timeout: 10_000 }).catch(() => undefined); await settle();
          if (!(await pw.count())) return 'Error: there is no password box on this page (the email step did not lead to one).';
        }
        if (this.creds.fields?.length) {
          // A sign-in with more than two boxes: each is found by its words (label, placeholder or name) and filled by the platform.
          for (const f of this.creds.fields) {
            const box = p.getByLabel(f.label, { exact: true }).or(p.getByPlaceholder(f.label, { exact: true })).or(p.locator(`input[name="${f.label.replace(/"/g, '')}"], select[name="${f.label.replace(/"/g, '')}"]`)).first();
            if (!(await box.count())) continue;
            if ((await box.evaluate((e) => e.tagName)) === 'SELECT') await box.selectOption({ label: f.value }).catch(() => undefined); else await box.fill(f.value);
          }
        } else if ((await userBox.count()) && (await userBox.isVisible()) && !(await userBox.inputValue())) await userBox.fill(this.creds.username);
        if (this.creds.password) await pw.first().fill(this.creds.password);
        const here = new URL(p.url()).pathname;
        const named = p.getByRole('button', { name: /log ?in|sign ?in|continue|masuk/i });
        await ((await named.count()) ? named : p.locator('button[type=submit], input[type=submit], button:not([type])')).first().click(); // the button that says it logs in, else the first submit
        await p.waitForURL((u) => u.pathname !== here, { timeout: 20_000 }).catch(() => undefined); // signed in means the page has moved on; a wrong password stays and is reported as it is
        await settle();
        if (await this.current().locator('input[type=password]').count()) { this.failedLogins++; return 'The sign-in page is still showing, so the sign-in did not work (the page may say why). Do not try more than once more.'; }
        this.failedLogins = 0;
        return 'Signed in with the stored credentials.'; // the model is told the outcome, never the password
      }
      const el = 'ref' in a ? await this.at(a.ref) : null;
      if (!el) return `Error: there is nothing numbered ${'ref' in a ? a.ref : '?'} on this page.`;
      if (a.action === 'type') { if (await el.evaluate((e) => (e as HTMLInputElement).type === 'password')) this.secretsTyped.add(a.text); await el.fill(a.text); return `Typed into ${a.ref}.`; }
      if (a.action === 'select') { await el.selectOption({ label: a.text }); await settle(); return `Chose "${a.text}" in ${a.ref}.`; }
      if (a.action === 'hover') { await el.hover({ timeout: 5000 }); await p.waitForTimeout(600); return `Hovered over ${a.ref}.`; }
      const kind = await el.evaluate((e) => { const t = (e as HTMLInputElement).type; return e.tagName === 'SELECT' ? 'select' : e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !['submit', 'button', 'checkbox', 'radio', 'image', 'file', 'reset'].includes(t)) ? 'text' : ''; });
      if (kind === 'text') { await el.click({ timeout: 5000 }).catch(() => undefined); return `Clicked ${a.ref}, but it is a text box: to fill it use {"action":"type","ref":${a.ref},"text":"..."}, then press Enter or click the button that goes with it.`; }
      if (kind === 'select') return `${a.ref} is a drop-down: to choose from it use {"action":"select","ref":${a.ref},"text":"<option text>"}.`;
      const before = this.blocked.length, dl = this.downloads.length, pages = this.context.pages().length;
      this.sawAttachment = false;
      const link = await el.evaluate((e) => (e.tagName === 'A' ? (e.getAttribute('href') ?? '') : '')), url = p.url();
      await el.click({ timeout: 5000 }); await settle(); await this.current().waitForTimeout(250);
      // A link that was clicked and did not take the page anywhere is almost certainly a file on its way (or the response already said so): wait for it, up to ten seconds.
      if (this.sawAttachment || (!link.startsWith('#') && this.current().url() === url && this.context.pages().length === pages)) for (let i = 0; i < (this.sawAttachment || link ? 100 : 40) && this.downloads.length === dl && this.blocked.length === before; i++) await this.current().waitForTimeout(100); // a click on something with no address waits 4 s for a file, not 10
      if (this.blocked.length > before) return this.blocked.slice(before).some((x) => x.startsWith('write:')) ? 'That would change something on the site, so it was NOT sent. A person has to approve it first.' : `That tried to reach another site (${this.blocked.at(-1)}), which is not allowed here, so it did not happen.`;
      const asked = this.dialogs.length ? ` (the page showed a box: ${this.dialogs.at(-1)}; questions are declined)` : '';
      return this.downloads.length > dl ? `Downloaded ${this.downloads.at(-1)!.name}. The platform keeps the file; its first lines, as data:
<data>${this.downloads.at(-1)!.content ? `(${this.downloads.at(-1)!.content.split(String.fromCharCode(10)).filter(Boolean).length} lines in the whole file)${String.fromCharCode(10)}` : ''}${this.downloads.at(-1)!.content ? this.downloads.at(-1)!.content.split(String.fromCharCode(10)).slice(0, 12).join(String.fromCharCode(10)).slice(0, 900) : `(a binary file, ${this.downloads.at(-1)!.bytes.length} bytes)`}</data>` : `Clicked ${a.ref}.${this.context.pages().length > pages ? ' A new tab opened and is now the one you see.' : ''}${asked}`;
    } catch (e) { return `Error: ${(e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 160)}`; }
  }
}

// Runs inside every frame of the page: lists what can be used, numbered from `start`.
function readPage(start: number) {
  let n = start;
  const deep = (root: ParentNode, sel: string): HTMLElement[] => {
    const r = Array.from(root.querySelectorAll<HTMLElement>(sel));
    for (const h of Array.from(root.querySelectorAll<HTMLElement>('*'))) if (h.shadowRoot) r.push(...deep(h.shadowRoot, sel));
    return r;
  };
  const seen = (e: Element) => {
    const d = e.closest('details:not([open])'); if (d && !e.closest('summary')) return false;
    const r = e.getBoundingClientRect(), st = getComputedStyle(e);
    if (e.closest('[aria-hidden=true]') || Number(st.opacity) === 0) return false;
    // placed far off the page (a trap for robots, invisible to a person)
    if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0) return false;
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  const own = (el: Element) => [...el.childNodes].filter((x) => x.nodeType === 3).map((x) => x.textContent).join(' ').replace(/\s+/g, ' ').trim();
  const nameOf = (e: HTMLElement) => {
    const lab = (e as HTMLInputElement).labels?.[0] ?? e.closest('label');
    const near = (e as HTMLInputElement).type === 'checkbox' || (e as HTMLInputElement).type === 'radio' ? ((lab ? (lab as HTMLElement).innerText : '') || e.parentElement?.innerText || '') : '';
    const img = e.querySelector('img[alt]')?.getAttribute('alt') ?? '', ttl = e.getAttribute('title') || e.getAttribute('data-original-title') || e.getAttribute('data-title') || '';
    const tail = e.tagName === 'A' ? decodeURIComponent((e.getAttribute('href') ?? '').split('?')[0].split('/').filter(Boolean).pop() ?? '').replace(/^javascript:.*/, '') : '';
    return (e.getAttribute('aria-label') || near || (lab ? own(lab) : '') || (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? (e as HTMLInputElement).placeholder : '') || e.innerText || (e as HTMLInputElement).value || (e as HTMLInputElement).name || ttl || img || tail || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  };
  // Long pages: the start and the end are shown; the middle can be searched with the find action.
  const cut = (t: string) => (t.length <= 3500 ? t : `${t.slice(0, 2400)}\n[... ${t.length - 3100} characters not shown: use the find action with a word to look inside ...]\n${t.slice(-700)}`);
  deep(document, '[data-ref]').forEach((e) => e.removeAttribute('data-ref'));
  const out: { ref: number; role: string; name: string; value?: string; options?: string[]; href?: string; checked?: boolean; secret?: boolean }[] = [];
  for (const e of deep(document, 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=menuitem],[role=link]')) {
    if (!seen(e) || out.length >= 150) continue;
    e.setAttribute('data-ref', String(++n));
    const tag = e.tagName.toLowerCase(), type = (e as HTMLInputElement).type;
    const role = tag === 'a' ? 'link' : tag === 'select' ? 'select' : type === 'checkbox' || type === 'radio' ? 'checkbox' : tag === 'textarea' || (tag === 'input' && !['submit', 'button', 'checkbox', 'radio'].includes(type)) ? 'textbox' : tag === 'summary' ? 'disclosure' : 'button';
    out.push({ ref: n, role, name: nameOf(e), ...(role === 'textbox' || role === 'select' ? { value: type === 'password' ? ((e as HTMLInputElement).value ? '(hidden)' : '') : (e as HTMLInputElement).value } : {}), ...(role === 'checkbox' ? { checked: (e as HTMLInputElement).checked } : {}), ...(type === 'password' ? { secret: true } : {}), ...(role === 'select' ? { options: Array.from((e as HTMLSelectElement).options).map((o) => o.text) } : {}), ...(tag === 'a' ? { href: e.getAttribute('href') ?? '' } : {}) });
  }
  // Sites that build menus from plain elements: anything that shows a pointer cursor, has some words, and is not part of something already listed, is clickable too.
  if (out.length < 150) {
    for (const e of deep(document, 'a:not([href]), li, div, span, td, p, i, label, h3, h4')) {
      if (out.length >= 150) break;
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
  // Visible text, including text inside open shadow roots.
  const shadowText = deep(document, '*').filter((h) => h.shadowRoot).map((h) => (h.shadowRoot!.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  // Text a person cannot see (see-through, placed off the page, marked hidden) is left out of what the agent reads: it is where pages hide instructions for robots.
  const hidden: { e: HTMLElement; old: string }[] = [];
  for (const e of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
    if (e.closest('[data-hidden-by-reader]') || getComputedStyle(e).display === 'none') continue;
    const r = e.getBoundingClientRect();
    if (e.getAttribute('aria-hidden') === 'true' || Number(getComputedStyle(e).opacity) === 0 || ((r.right + scrollX <= 0 || r.bottom + scrollY <= 0) && r.width > 0)) { hidden.push({ e, old: e.getAttribute('style') ?? '' }); e.setAttribute('data-hidden-by-reader', '1'); e.style.setProperty('display', 'none', 'important'); }
  }
  const text = document.body.innerText.replace(/\n{3,}/g, '\n\n');
  for (const h of hidden) { h.e.removeAttribute('data-hidden-by-reader'); if (h.old) h.e.setAttribute('style', h.old); else h.e.removeAttribute('style'); }
  return { n, out, url: location.pathname + location.search, title: document.title, text: cut(text + (shadowText ? `\n${shadowText}` : '')) };
}

export const describeSnap = (s: Snap) => `URL: ${s.url}\nTitle: ${s.title}\n\nVisible text:\n${s.text}\n\nWhat can be used:\n${s.elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"${e.href ? ` -> ${e.href}` : ''}${e.checked !== undefined ? (e.checked ? ' (ticked)' : ' (not ticked)') : ''}${e.value !== undefined && e.value !== '' ? ` value="${e.value}"` : ''}${e.options ? ` options: ${e.options.join(' | ')}` : ''}`).join('\n')}`;
