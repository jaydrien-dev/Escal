import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import { cleanInput } from './live.ts';
import { createServer, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { READ_POST, Session, findBrowser, type Action, type Creds } from './browser.ts';
import { startPortal, type Variant } from './portal.ts';
import { SCENARIOS, startScenarioSite, PASSWORD as SPASS } from './scenarios.ts';

// The "computer" that lives INSIDE a sandbox (E2B trial, 13 Nov 2026): Chrome, the fake portal and the browser layer, behind a narrow HTTP interface. The agent loop (and the
// model key) stay outside. Only five things can be asked: open, snapshot, act, state, close. There is no way to run arbitrary code or open Chrome's debugging port from
// outside, every request needs the secret token the sandbox was started with, and the browser layer's rules (one site, no writes, no password in view) apply in here too.
// In real use the target site would be a remote address chosen when the session is opened; for the trial it is the portal started next to Chrome.
let TOKEN = process.env.COMPUTER_TOKEN ?? ''; // changed once by /rekey when the machine was started from a snapshot (which carries the first token)
const PORT = Number(process.env.COMPUTER_PORT ?? 8080);
const READ = READ_POST;
// The machine's screen (a desktop image: Xvfb with Chrome filling it). With DISPLAY set the browser is a real window, and /stream sends the screen as motion JPEG at up to 30 pictures a second.
const SCREEN = (process.env.COMPUTER_SCREEN ?? '').match(/^(\d+)x(\d+)$/);
const display = SCREEN && process.env.DISPLAY ? { width: Number(SCREEN[1]), height: Number(SCREEN[2]) } : undefined;
const FPS = Number(process.env.COMPUTER_FPS ?? 60);
const viewers = new Set<ServerResponse>();
const liveClients = new Set<WebSocket>(); // the live link (see below): the screen out as pictures, a person's input in
let grab: ChildProcess | null = null, idle: NodeJS.Timeout | undefined;
let frames = 0, lastSent: Buffer | null = null, lastSentAt = 0; // a picture identical to the last one is not sent again (a still page costs nothing), but one goes out every half second so a viewer who joins sees it
function startGrab() {
  if (grab || !display) return;
  // x11grab reads the screen; image2pipe writes one JPEG after another, which is cut apart again at each end-and-start marker (a marker byte inside the picture is always doubled, so this cannot cut a picture).
  grab = spawn('ffmpeg', ['-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 'x11grab', '-framerate', String(FPS), '-draw_mouse', '0', '-video_size', `${display.width}x${display.height}`, '-i', process.env.DISPLAY!, '-c:v', 'mjpeg', '-q:v', '18', '-f', 'image2pipe', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let buf = Buffer.alloc(0);
  const cut = Buffer.from([0xff, 0xd9, 0xff, 0xd8]);
  grab.stdout!.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (let i = buf.indexOf(cut); i >= 0; i = buf.indexOf(cut)) {
      const jpeg = buf.subarray(0, i + 2); buf = buf.subarray(i + 2); frames++;
      const head = Buffer.from(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
      for (const v of viewers) if (!v.writableNeedDrain) { v.write(head); v.write(jpeg); v.write('\r\n'); } // a slow viewer misses pictures instead of making a queue
      const now = Date.now(), repeat = lastSent !== null && lastSent.equals(jpeg) && now - lastSentAt < 500;
      if (!repeat) { lastSent = Buffer.from(jpeg); lastSentAt = now; for (const w of liveClients) if (w.bufferedAmount < 300_000) w.send(jpeg, { binary: true }); }
    }
  });
  grab.on('exit', () => { grab = null; });
}
function stopGrabSoon(ms = 5_000) { clearTimeout(idle); idle = setTimeout(() => { if (!viewers.size) { grab?.kill('SIGKILL'); grab = null; } }, ms); idle.unref(); }
/** Called once a session is open: capture starts now, so the first picture is there when someone looks; if nobody looks within 30 s it stops again. */
const warm = () => { startGrab(); stopGrabSoon(30_000); };
let scen: Awaited<ReturnType<typeof startScenarioSite>> | null = null;
let session: Session | null = null, portal: Awaited<ReturnType<typeof startPortal>> | null = null;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const body = (req: import('node:http').IncomingMessage) => new Promise<Record<string, unknown>>((ok) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });

export const server = createServer(async (req, res) => {
  const send = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (!TOKEN || !same(String(req.headers['x-token'] ?? ''), TOKEN)) return send(401, { error: 'A valid token is needed.' });
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  try {
    if (req.method === 'POST' && path === '/rekey') { const t = String((await body(req)).token ?? ''); if (t.length < 32) return send(400, { error: 'The token is too short.' }); TOKEN = t; return send(200, { ok: true }); }
    if (req.method === 'POST' && path === '/open') {
      const b = await body(req);
      if (session) return send(409, { error: 'A session is already open.' });
      if (b.blank === true) {
        // A browser with no site yet (the helper has not chosen one): Chrome is up and reaches nothing until /navigate gives it a site. Saves the start-up time when the site is known.
        session = await Session.open('https://blank.invalid', { username: '', password: '' }, findBrowser(), true, { display, loginPaths: [], readPost: READ });
        warm();
        return send(200, { ok: true });
      }
      if (typeof b.scenario === 'string') {
        // A scenario of the invented awkward site (scenarios.ts), served next to Chrome in this sandbox.
        const sc = SCENARIOS.find((x) => x.id === b.scenario);
        if (!sc) return send(404, { error: 'No such scenario.' });
        scen = await startScenarioSite();
        const creds = sc.wrongPassword ? { ...(b.creds as Creds), password: `${SPASS}-wrong` } : b.creds as Creds;
        session = await Session.open(scen.url, creds, findBrowser(), true, { display, loginPaths: ['/login', '/auth'], extraOrigins: sc.sso ? [scen.ssoUrl] : [], readPost: READ });
        await session.page.goto(`${scen.url}${sc.start ?? `/login?next=${encodeURIComponent(`/s/${sc.id}/`)}`}`);
        warm();
        return send(200, { ok: true });
      }
      if (typeof b.site === 'string') {
        // A real site (founder, 12 Nov 2026): one login page, read-only. The rules are fixed in here and cannot be loosened from outside: one site, only the login may be submitted, and a POST named like a read (Get, List, ...) may pass.
        const site = new URL(b.site);
        session = await Session.open(site.origin, b.creds as Creds, findBrowser(), true, { display, loginPaths: [site.pathname], extraOrigins: (Array.isArray(b.extraOrigins) ? b.extraOrigins : []).map(String).filter((x) => /^https:\/\/[^/]+$/.test(x)).slice(0, 5), slowMs: 1500, readPost: READ });
        await session.page.goto(site.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
        warm();
        return send(200, { ok: true });
      }
      portal = await startPortal((b.variant === 'v2' ? 'v2' : 'v1') as Variant);
      session = await Session.open(portal.url, b.creds as Creds, findBrowser(), true, { display });
      await session.page.goto(`${portal.url}/login`);
      warm();
      return send(200, { ok: true });
    }
    if (req.method === 'GET' && path === '/stream') {
      if (!display) return send(404, { error: 'This machine has no screen.' });
      if (viewers.size >= 4) return send(429, { error: 'Too many viewers.' });
      res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=frame', 'cache-control': 'no-store', connection: 'keep-alive' });
      viewers.add(res); startGrab();
      req.on('close', () => { viewers.delete(res); if (!viewers.size && !liveClients.size) stopGrabSoon(); });
      return;
    }
    if (req.method === 'GET' && path === '/display') return send(200, { display: display ?? null, fps: FPS, frames, viewers: viewers.size });
    if (!session) return send(409, { error: 'No session is open.' });
    if (req.method === 'POST' && path === '/navigate') {
      // The same browser for another site (a helper's next job): the one-site rules move to that site. Real sites only.
      const b = await body(req);
      const site = new URL(String(b.site));
      await session.setSite(site.origin, b.creds as Creds, { loginPaths: [site.pathname], extraOrigins: (Array.isArray(b.extraOrigins) ? b.extraOrigins : []).map(String).filter((x) => /^https:\/\/[^/]+$/.test(x)).slice(0, 5) });
      await session.goto(site.toString());
      await session.page.bringToFront().catch(() => undefined); // the window with the page is the one on top
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && path === '/reopen') {
      // After a snapshot restore Chrome's drawing can stall: start Chrome again (blank, on the screen that is already up) so the window is one that was never frozen.
      await session?.close().catch(() => undefined); session = null;
      session = await Session.open('https://blank.invalid', { username: '', password: '' }, findBrowser(), true, { display, loginPaths: [], readPost: READ });
      warm();
      return send(200, { ok: true });
    }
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
// The live link: one WebSocket, token needed. Pictures go out as fast as they are made; a person's mouse, wheel and keys come in and are done at once, one after another (moves are merged: only the latest is done).
const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path !== '/live' || !TOKEN || !same(String(req.headers['x-token'] ?? ''), TOKEN)) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return void socket.destroy(); }
  if (!display) { socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return void socket.destroy(); }
  wss.handleUpgrade(req, socket, head, (ws) => {
    liveClients.add(ws); startGrab();
    let queue: Promise<void> = Promise.resolve(), pendingMove: ReturnType<typeof cleanInput> = null;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let raw: unknown; try { raw = JSON.parse(String(data)); } catch { return; }
      // Taking over, switched on over this same link: it arrives ahead of the person's first click, so the click does not wait for a separate round trip. (Switching off stays on the ordinary call, which the platform waits for.)
      if (raw && typeof raw === 'object' && (raw as { t?: unknown }).t === 'takeover') { if (session && (raw as { on?: unknown }).on === true) session.takeover = true; return; }
      const m = cleanInput(raw); if (!m || !session) return;
      if (m.t === 'move') { if (pendingMove) { pendingMove = m; return; } pendingMove = m; queue = queue.then(async () => { const mv = pendingMove; pendingMove = null; if (mv) await session?.liveInput(mv).catch(() => undefined); }); return; }
      queue = queue.then(() => session?.liveInput(m).catch(() => undefined));
    });
    ws.on('close', () => { liveClients.delete(ws); if (!viewers.size && !liveClients.size) stopGrabSoon(); });
  });
});
if (process.env.COMPUTER_AUTOSTART !== '0' && /computer\.(ts|mjs)$/.test(process.argv[1] ?? '')) server.listen(PORT, '0.0.0.0', () => console.log(`computer ready on ${PORT}`));
