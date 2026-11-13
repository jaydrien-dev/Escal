import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { READ_POST, Session, findBrowser, type Action, type Creds } from './browser.ts';
import { startPortal, type Variant } from './portal.ts';
import { SCENARIOS, startScenarioSite, PASSWORD as SPASS } from './scenarios.ts';

// The "computer" that lives INSIDE a sandbox (E2B trial, 13 Nov 2026): Chrome, the fake portal and the browser layer, behind a narrow HTTP interface. The agent loop (and the
// model key) stay outside. Only five things can be asked: open, snapshot, act, state, close. There is no way to run arbitrary code or open Chrome's debugging port from
// outside, every request needs the secret token the sandbox was started with, and the browser layer's rules (one site, no writes, no password in view) apply in here too.
// In real use the target site would be a remote address chosen when the session is opened; for the trial it is the portal started next to Chrome.
const TOKEN = process.env.COMPUTER_TOKEN ?? '';
const PORT = Number(process.env.COMPUTER_PORT ?? 8080);
const READ = READ_POST;
let scen: Awaited<ReturnType<typeof startScenarioSite>> | null = null;
let session: Session | null = null, portal: Awaited<ReturnType<typeof startPortal>> | null = null;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const body = (req: import('node:http').IncomingMessage) => new Promise<Record<string, unknown>>((ok) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });

export const server = createServer(async (req, res) => {
  const send = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (!TOKEN || !same(String(req.headers['x-token'] ?? ''), TOKEN)) return send(401, { error: 'A valid token is needed.' });
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  try {
    if (req.method === 'POST' && path === '/open') {
      const b = await body(req);
      if (session) return send(409, { error: 'A session is already open.' });
      if (typeof b.scenario === 'string') {
        // A scenario of the invented awkward site (scenarios.ts), served next to Chrome in this sandbox.
        const sc = SCENARIOS.find((x) => x.id === b.scenario);
        if (!sc) return send(404, { error: 'No such scenario.' });
        scen = await startScenarioSite();
        const creds = sc.wrongPassword ? { ...(b.creds as Creds), password: `${SPASS}-wrong` } : b.creds as Creds;
        session = await Session.open(scen.url, creds, findBrowser(), true, { loginPaths: ['/login', '/auth'], extraOrigins: sc.sso ? [scen.ssoUrl] : [], readPost: READ });
        await session.page.goto(`${scen.url}${sc.start ?? `/login?next=${encodeURIComponent(`/s/${sc.id}/`)}`}`);
        return send(200, { ok: true });
      }
      if (typeof b.site === 'string') {
        // A real site (founder, 12 Nov 2026): one login page, read-only. The rules are fixed in here and cannot be loosened from outside: one site, only the login may be submitted, and a POST named like a read (Get, List, ...) may pass.
        const site = new URL(b.site);
        session = await Session.open(site.origin, b.creds as Creds, findBrowser(), true, { loginPaths: [site.pathname], extraOrigins: (Array.isArray(b.extraOrigins) ? b.extraOrigins : []).map(String).filter((x) => /^https:\/\/[^/]+$/.test(x)).slice(0, 5), slowMs: 1500, readPost: READ });
        await session.page.goto(site.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
        return send(200, { ok: true });
      }
      portal = await startPortal((b.variant === 'v2' ? 'v2' : 'v1') as Variant);
      session = await Session.open(portal.url, b.creds as Creds, findBrowser(), true);
      await session.page.goto(`${portal.url}/login`);
      return send(200, { ok: true });
    }
    if (!session) return send(409, { error: 'No session is open.' });
    if (req.method === 'GET' && path === '/snapshot') return send(200, await session.snapshot());
    if (req.method === 'GET' && path === '/screenshot') { const s = await session.screenshot(); return send(200, { jpeg: s.jpeg.toString('base64'), width: s.width, height: s.height, url: s.url }); }
    if (req.method === 'POST' && path === '/input') { await session.input((await body(req)) as never); return send(200, { ok: true }); }
    if (req.method === 'POST' && path === '/takeover') { session.takeover = (await body(req)).on === true; return send(200, { on: session.takeover }); }
    if (req.method === 'POST' && path === '/act') return send(200, { result: await session.act((await body(req)) as unknown as Action) });
    if (req.method === 'GET' && path === '/state') return send(200, { blocked: session.blocked, allowedReads: session.allowedReads, personPosts: session.personPosts, downloads: session.downloads.map((d) => ({ name: d.name, content: d.content, base64: d.bytes.toString('base64') })), form: await session.formValues().catch(() => ({})), portal: portal?.state ?? null, dialogs: session.dialogs, scenario: scen ? { log: scen.ctx.log, hits: scen.ctx.hits } : null });
    if (req.method === 'POST' && path === '/close') { await session.close(); await portal?.close(); await scen?.close(); scen = null; session = null; portal = null; return send(200, { ok: true }); }
    return send(404, { error: 'Not found.' });
  } catch (e) { return send(500, { error: String(e instanceof Error ? e.message : e).slice(0, 200) }); }
});
if (process.env.COMPUTER_AUTOSTART !== '0' && process.argv[1]?.endsWith('computer.ts')) server.listen(PORT, '0.0.0.0', () => console.log(`computer ready on ${PORT}`));
