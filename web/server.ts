import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { AccountError, authenticate, login, logout, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { approve, canDecide, edit, getApproval, reject, type ApprovalRow } from '../approvals/approvals.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';
import type { Queryable } from '../tenancy/dal.ts';
import { claudeWriter } from '../agents/writer.ts';
import { defaultJev } from '../decisions/jev.ts';
import type { ChatDeps } from '../chat/chat.ts';
import { claudeDrafter } from '../workflows/builder.ts';
import { isLang, t, type Lang } from './i18n.ts';
import { memoryAct, memoryInbox, openOffer, tabRoute } from './tabs.ts';
import { auditPage, errorPage, inboxPage, loginPage, sourcePage, type CardData, type Ctx, type Flash, type TrailEntry } from './pages.ts';

// Server-rendered pages and plain forms: no client script, so nothing to ship but HTML and CSS.
// Every request is authenticated against the database; the cookie is only the session token.
const COOKIE = 'escal_session';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
};

const cookies = (req: IncomingMessage) =>
  Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), decodeURIComponent(c.slice(c.indexOf('=') + 1))]));

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 100_000) throw new AccountError('request too large'); }
  return new URLSearchParams(body);
}

const SORRY = 'Something went wrong on our side. Nothing was sent. Check the Inbox before trying again, and quote the reference below if you contact support.';

// Every error shown to a person carries a reference. Support finds it in the organisation's audit log (error.reported) or the server log.
// The audit entry holds the reference and error type only, never the message, which could contain customer text.
async function report(a: Actor | undefined, e: unknown): Promise<string> {
  const ref = `ERR-${randomUUID().slice(0, 8).toUpperCase()}`;
  if (!(e instanceof AccountError)) console.error(ref, e);
  if (a) { try { await appendAudit(a.dal, { actor: a.profileId, action: 'error.reported', entity: `error:${ref}`, after: { ref, kind: e instanceof AccountError ? 'user' : 'system' } }); } catch { /* the page still carries the reference */ } }
  return ref;
}

// Without `deps` the real services are used; they fail politely when their keys are missing (a person then decides).
export function createApp(db: Queryable, storage: Storage, deps: ChatDeps = { jev: defaultJev(), drafter: claudeDrafter(), writer: claudeWriter('chat-v1') }) {
  const send = (res: ServerResponse, status: number, html: string, extra: Record<string, string | string[]> = {}) => { res.writeHead(status, { ...HEADERS, ...extra }); res.end(html); };
  const redirect = (res: ServerResponse, to: string, extra: Record<string, string | string[]> = {}) => { res.writeHead(303, { location: to, ...extra }); res.end(); };
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';

  async function inbox(a: Actor): Promise<CardData[]> {
    const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
    const workflows = new Map((await a.dal.find<{ id: string; name: string }>('workflows')).map((w) => [w.id, w.name]));
    const open = (await a.dal.find<ApprovalRow>('approvals')).filter((x) => x.status === 'pending' || x.status === 'escalated');
    const mine = await Promise.all(open.map(async (ap) => (await canDecide(a, ap)) ? ap : null));
    return mine.filter((ap): ap is ApprovalRow => ap !== null).map((ap) => ({ ap, workflow: workflows.get(ap.workflow_id) ?? null, names }));
  }

  const extras = async (a: Actor) => ({ memory: await memoryInbox(a), offer: await openOffer(a) });

  async function trail(a: Actor, id: string) {
    await getApproval(a.dal, id);
    const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
    const events = await a.dal.find<TrailEntry>('audit_log', { entity: `approval:${id}` });
    return { events, names };
  }

  async function decide(a: Actor, id: string, verb: string, f: URLSearchParams) {
    const note = f.get('note')?.trim() || undefined;
    if (verb === 'approve') await approve(a, id, note);
    else if (verb === 'reject') await reject(a, id, note);
    else {
      const ap = await getApproval(a.dal, id);
      const next = { ...(ap.proposal.after as Record<string, unknown>) };
      for (const [k, v] of Object.entries(next)) {
        const raw = f.get(`f_${k}`);
        if (raw === null) continue;
        if (typeof v === 'number') { const n = Number(raw); if (raw.trim() === '' || !Number.isFinite(n)) throw new AccountError(`Enter a number for ${k.replace(/_/g, ' ')}.`); next[k] = n; }
        else if (typeof v === 'string') next[k] = raw;
      }
      await edit(a, id, next, note);
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const jar = cookies(req);
    const asked = url.searchParams.get('lang');
    const setLang: Record<string, string> = isLang(asked) ? { 'set-cookie': `lang=${asked}; Path=/; SameSite=Strict${secure}` } : {};
    const lang: Lang = isLang(asked) ? asked : isLang(jar.lang) ? jar.lang : 'en';
    const c: Ctx = { lang, path: url.pathname };
    const post = req.method === 'POST';
    if (req.method !== 'GET' && !post) return send(res, 405, errorPage(c, 'Method not allowed', await report(undefined, new AccountError('405'))));

    if (url.pathname === '/login') {
      if (!post) return send(res, 200, loginPage(c), setLang);
      const f = await form(req);
      try {
        const token = await login(db, f.get('email') ?? '', f.get('password') ?? '', f.get('code') || undefined);
        return redirect(res, '/inbox', { 'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}` });
      } catch { return send(res, 401, loginPage(c, true)); }
    }

    let a: Actor;
    try { a = await authenticate(db, jar[COOKIE] ?? ''); } catch { return redirect(res, '/login'); }
    if (url.pathname === '/logout' && post) {
      await logout(a);
      return redirect(res, '/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Max-Age=0` });
    }
    if (url.pathname === '/') return redirect(res, '/inbox');

    const tab = url.pathname.slice(1);
    try {
      if (!post && url.pathname === '/inbox') {
        const kind = url.searchParams.get('done'), id = url.searchParams.get('id') ?? '';
        const flash: Flash | undefined = kind && ['approved', 'rejected', 'edited'].includes(kind) && new RegExp(`^${UUID}$`).test(id) ? { kind, id } : undefined;
        const ok = url.searchParams.get('ok');
        const note: Flash | undefined = flash ?? (ok === 'members.offerAccepted' || ok === 'inbox.mem.done' ? { ok: t(lang, ok) } : undefined);
        return send(res, 200, inboxPage(c, await inbox(a), note, await extras(a)), setLang);
      }
      if (['chat', 'business', 'memory', 'operations', 'settings'].includes(tab) || /^(chat|business|memory|settings)\//.test(url.pathname.slice(1))) {
        const r = await tabRoute({ a, c, url, post, req, form: () => form(req), deps, storage });
        if (r) return 'to' in r ? redirect(res, r.to) : send(res, r.status, r.html, setLang);
      }

      const mem = url.pathname.match(new RegExp(`^/inbox/memory/(${UUID})/(approve|reject|keep|affected)$`));
      if (mem && post) {
        try { await memoryAct(a, mem[1], mem[2], await form(req)); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }

      const m = url.pathname.match(new RegExp(`^/approvals/(${UUID})/(approve|reject|edit|audit)$`));
      if (m && post && m[2] !== 'audit') {
        try { await decide(a, m[1], m[2], await form(req)); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, `/inbox?done=${m[2] === 'approve' ? 'approved' : m[2] === 'reject' ? 'rejected' : 'edited'}&id=${m[1]}`);
      }
      if (m && !post && m[2] === 'audit') {
        const { events, names } = await trail(a, m[1]);
        return send(res, 200, auditPage(c, events, names), setLang);
      }

      const s = url.pathname.match(new RegExp(`^/sources/(${UUID})$`));
      if (s && !post) {
        const [doc] = await a.dal.find<{ type: string; filename: string; file_path: string }>('source_documents', { id: s[1] });
        if (!doc) return send(res, 404, errorPage(c, 'We could not find that source.', await report(a, new AccountError('404'))));
        const text = ['text', 'eml', 'xlsx'].includes(doc.type) ? sourceOf(doc, await readFile(join(storage.root, doc.file_path))).text : undefined;
        return send(res, 200, sourcePage(c, doc.filename, text), setLang);
      }
      return send(res, 404, errorPage(c, 'We could not find that page.', await report(a, new AccountError('404'))));
    } catch (e) {
      const ref = await report(a, e);
      return e instanceof AccountError ? send(res, 400, errorPage(c, e.message, ref)) : send(res, 500, errorPage(c, SORRY, ref));
    }
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch(async (e) => { const ref = await report(undefined, e); if (!res.headersSent) send(res, 500, errorPage({ lang: 'en', path: '/' }, SORRY, ref)); else res.end(); });
  };
}

export const listen = (db: Queryable, storage: Storage, port = 0, deps?: ChatDeps): Promise<Server> =>
  new Promise((ok) => { const s = createServer(createApp(db, storage, deps)); s.listen(port, '127.0.0.1', () => ok(s)); });
