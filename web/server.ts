import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { acceptInvite, AccountError, authenticate, login, logout, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { approve, canDecide, edit, escalateOverdue, getApproval, reject, type ApprovalRow } from '../approvals/approvals.ts';
import { llmAssist, sourceOf, type Storage } from '../extraction/extract.ts';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { productionExecutors } from '../workflows/dispatch.ts';
import { sweepRuns } from '../workflows/engine.ts';
import { llmWriter } from '../agents/writer.ts';
import { ownerHtml, ownerView } from './owner.ts';
import { alertsFor, resolveAlert, runLoops } from '../agents/loops.ts';
import { allPaused } from '../agents/core.ts';
import { sweepChainOften } from '../chat/chain.ts';
import { sweepChasesOften } from '../chat/chase.ts';
import { beat, helpersNeedCount } from '../agents/overview.ts';
import { sweepRepeatsOften } from '../chat/repeat.ts';
import { sweepRenewalsOften } from '../chat/renewals.ts';
import { fileNewOften, monthPackOften } from '../agents/filing.ts';
import { goalStatuses, sweepGoals } from '../chat/goals.ts';
import { doIt } from '../chat/session.ts';
import { planItems } from './plan.ts';
import { briefHtml, briefView } from './brief.ts';
import { todayHtml, todayView } from './today.ts';
import { assignAction, completeAction, dailyBrief } from '../agents/secretary.ts';
import { llmAsk, llmBrain, llmClientReader, llmQuoter, llmRfqReader } from '../agents/llm.ts';
import { runQueued } from '../agents/team.ts';
import { sweepQuietOften } from '../chat/followup.ts';
import { proposeLessonsOften } from '../agents/lessons.ts';
import { proposePricesOften } from '../extraction/priceproposal.ts';
import { readPage } from '../integrations/webpage.ts';
import { chatsWaiting } from '../chat/forms.ts';
import { backCard, backFromAway, seenBack, snooze, snoozedNow, whileAway } from './inboxextras.ts';
import { e2bMachine } from '../portals/e2b.ts';
import { e2bWorkspace } from '../portals/workspace.ts';
import { portalService } from '../portals/service.ts';
import { defaultJev } from '../decisions/jev.ts';
import { send as sendChat, type ChatDeps } from '../chat/chat.ts';
import { actsFor, CHAT_LINK } from './alertactions.ts';
import { llmDrafter } from '../workflows/builder.ts';
import { isLang, t, type Lang } from './i18n.ts';
import { LIVE_CSP_HASH, LIVE_SCRIPT } from './operations.ts';
import { COMPOSER_CSP_HASH, COMPOSER_SCRIPT } from './composer.ts';
import { PRINT_CSP_HASH, PRINT_SCRIPT } from './quote.ts';
import { TAKEOVER_CSP_HASH, TAKEOVER_SCRIPT } from './takeoverpage.ts';
import { connect as liveConnect, PUSH_CSP_HASH, PUSH_SCRIPT, startLive, stopLive } from './live.ts';
import { openLink, smtpSender, startDigests, useLink } from './digest.ts';
import { MAX_AUDIO, transcribe } from '../chat/transcribe.ts';
import { approveRoutineAct, approveSelectedAct, memoryAct, taskAct, memoryInbox, openOffer, tabRoute, tidyAllAct, workAct } from './tabs.ts';
import { workInbox } from '../workflows/shadow.ts';
import { taskInbox } from '../workflows/tasks.ts';
import { pollSeconds, startPolling } from '../integrations/mailbox.ts';
import { startFileSync } from '../integrations/files.ts';
import { WORKPLACE_SYNC_SECONDS } from '../config/asks.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { exportAll } from '../tenancy/export.ts';
import { awayLines, bulkSafe, foundSoFar, handledSince, nextStep } from './inbox.ts';
import { onboardingSteps } from '../accounts/onboarding.ts';
import { colour } from './tokens.ts';
import { auditPage, errorPage, inboxPage, joinPage, linkDonePage, linkPage, loginPage, sourcePage, type CardData, type Ctx, type Flash, type TrailEntry } from './pages.ts';

// Server-rendered pages and plain forms: no client script, so nothing to ship but HTML and CSS.
// Every request is authenticated against the database; the cookie is only the session token.
const COOKIE = 'escal_session';
// Where to go after signing in. Only a path inside Settings, never another site.
const safeNext = (v: string | null | undefined): string | undefined => {
  if (!v) return undefined;
  const q = v.indexOf('?'), path = q < 0 ? v : v.slice(0, q), query = q < 0 ? '' : v.slice(q + 1);
  // the path stays inside Settings; the query (Google's code and scope, which holds https:// and slashes) is plain characters only
  return /^\/settings\/[A-Za-z0-9/_.-]*$/.test(path) && !path.includes('//') && /^[A-Za-z0-9_.~%:@&=+,/?-]*$/.test(query) ? v : undefined;
};
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; manifest-src 'self'; form-action 'self' https://accounts.google.com https://login.microsoftonline.com; base-uri 'none'; frame-ancestors 'none'",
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

// A page that carries one of the two known scripts may run exactly that script (by hash) and talk to this server; nothing else may.
const pageHeaders = (html: string, base: Record<string, string | string[]>) => {
  const hashes = [[LIVE_SCRIPT, LIVE_CSP_HASH], [COMPOSER_SCRIPT, COMPOSER_CSP_HASH], [PUSH_SCRIPT, PUSH_CSP_HASH], [TAKEOVER_SCRIPT, TAKEOVER_CSP_HASH], [PRINT_SCRIPT, PRINT_CSP_HASH]].filter(([s]) => html.includes(s)).map(([, h]) => h);
  return hashes.length ? { ...base, 'content-security-policy': `${HEADERS['content-security-policy']}; script-src ${hashes.join(' ')}; connect-src 'self'${html.includes(TAKEOVER_SCRIPT) ? '; img-src blob:' : ''}` } : base; // the live view shows the helper's browser as pictures it fetched itself
};

// Without `deps` the real services are used; they fail politely when their keys are missing (a person then decides).
// The real services. Each fails politely when its key is missing (a person then decides).
const realDeps = (storage: Storage): ChatDeps => {
  const jev = defaultJev();
  return { jev, drafter: llmDrafter(), writer: llmWriter('chat-v1'), quoter: llmQuoter, rfqReader: llmRfqReader, clientReader: llmClientReader, ask: llmAsk, assist: llmAssist(), sender: smtpSender() ?? undefined, team: { chatTools: true, brain: llmBrain, st: storage, jev, readPage: (a, site, path, open) => readPage(a, { st: storage, jev }, site, path, { open }), ...(process.env.E2B_API_KEY ? { portals: portalService({ machine: e2bMachine, st: storage, preview: true, workspace: e2bWorkspace }) } : {}) } };
};
export function createApp(db: Queryable, storage: Storage, deps: ChatDeps = realDeps(storage)) {
  // Every page that carries one of the known scripts gets exactly that script allowed by its hash, whichever route sent it (an error page keeps the live updates too).
  const send = (res: ServerResponse, status: number, html: string, extra: Record<string, string | string[]> = {}) => { res.writeHead(status, { ...pageHeaders(html, HEADERS), ...extra }); res.end(html); };
  const redirect = (res: ServerResponse, to: string, extra: Record<string, string | string[]> = {}) => { res.writeHead(303, { location: to, ...extra }); res.end(); };
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';

  async function inbox(a: Actor): Promise<CardData[]> {
    const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
    const workflows = new Map((await a.dal.find<{ id: string; name: string }>('workflows')).map((w) => [w.id, w.name]));
    const snoozed = await snoozedNow(a); // a card put off until later is hidden until then, never lost
    const open = (await a.dal.find<ApprovalRow>('approvals')).filter((x) => (x.status === 'pending' || x.status === 'escalated') && !snoozed.has(x.id));
    const mine = await Promise.all(open.map(async (ap) => (await canDecide(a, ap)) ? ap : null));
    return mine.filter((ap): ap is ApprovalRow => ap !== null).map((ap) => ({ ap, workflow: workflows.get(ap.workflow_id) ?? null, names }));
  }

  const extras = async (a: Actor) => {
    const snoozedAlerts = await snoozedNow(a);
    const x = { whileAway: await whileAway(a), waitingChats: await chatsWaiting(a), memory: await memoryInbox(a), offer: await openOffer(a), work: await workInbox(a), handled: await handledSince(a.dal, new Date(Date.now() - 86_400_000)), plan: await planItems(a, (await inbox(a)).map((x) => x.ap)), found: a.role === 'admin' ? await foundSoFar(a.dal) : null, goals: a.role === 'admin' ? await (async () => { const g = await goalStatuses(a); return { ok: g.filter((x) => x.ok).length, total: g.length }; })() : null, tasks: await taskInbox(a), alerts: (await alertsFor(a)).filter((x) => !snoozedAlerts.has(x.id)).map((x) => ({ id: x.id, key: x.key, agent: x.agent, summary: x.summary, reason: x.reason, link: x.link, draft: x.draft, lane: x.lane, urgent: x.urgent })), admin: a.role === 'admin' };
    // The closing lines and the next getting-started step are only worked out when they can show (an empty Inbox, an admin who is not set up yet).
    const ov = await ownerView(a);
    const bv = await briefView(a);
    const tv = await todayView(a, await dailyBrief(a));
    const back = await backFromAway(a);
    return { ...x, ownerHtml: ov || bv || tv || back ? (c: Ctx) => (back ? backCard(c, back) : '') + (tv ? todayHtml(c, tv) : '') + (bv ? briefHtml(c, bv) : '') + (ov ? ownerHtml(c, ov) : '') : undefined, away: await awayLines(a.dal), next: x.admin ? nextStep(await onboardingSteps(a)) : undefined };
  };

  // The number on the Inbox tab and in the browser tab title, on every page. ponytail: recounted per page view; cache it if a tenant gets big.
  async function waiting(a: Actor): Promise<number> {
    const [cards, x] = await Promise.all([inbox(a), extras(a)]);
    return cards.length + x.memory.length + x.work.length + x.tasks.length + x.alerts.length + (x.offer ? 1 : 0);
  }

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
    // On your own computer, "localhost" and "127.0.0.1" are two different sites to a browser, each with its own cookies. Google sends you back to the address
    // registered with it, so everything is kept on that one address: a visit by the other name is sent to the registered one.
    const base = process.env.OAUTH_REDIRECT_BASE_URL?.trim();
    if (req.method === 'GET' && base && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
      const asked = (req.headers.host ?? '').split(':')[0];
      if ((asked === 'localhost' || asked === '127.0.0.1') && asked !== new URL(base).hostname) { res.writeHead(307, { location: base + (req.url ?? '/') }); return void res.end(); }
    }
    const jar = cookies(req);
    const asked = url.searchParams.get('lang');
    const setLang: Record<string, string> = isLang(asked) ? { 'set-cookie': `lang=${asked}; Path=/; SameSite=Strict${secure}` } : {};
    const lang: Lang = isLang(asked) ? asked : isLang(jar.lang) ? jar.lang : 'en';
    const c: Ctx = { lang, path: url.pathname };
    const post = req.method === 'POST';
    if (req.method !== 'GET' && !post) return send(res, 405, errorPage(c, 'Method not allowed', await report(undefined, new AccountError('405'))));

    // Installable on a phone's home screen. No name beyond a plain word: the product name is not cleared for external use (CLAUDE.md).
    if (url.pathname === '/manifest.webmanifest') { res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=86400' }); return void res.end(JSON.stringify({ name: 'Work inbox', short_name: 'Inbox', start_url: '/inbox', display: 'standalone', theme_color: colour('brand'), background_color: colour('surface-100'), icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] })); }
    if (url.pathname === '/icon.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }); return void res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${colour('brand')}"/><path d="M18 33l9 9 19-20" fill="none" stroke="${colour('surface-0')}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`); }

    if (url.pathname === '/login') {
      if (!post) return send(res, 200, loginPage(c, false, safeNext(url.searchParams.get('next'))), setLang);
      const f = await form(req);
      try {
        const token = await login(db, f.get('email') ?? '', f.get('password') ?? '', f.get('code') || undefined);
        return redirect(res, safeNext(f.get('next')) ?? '/inbox', { 'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}` });
      } catch { return send(res, 401, loginPage(c, true, safeNext(f.get('next')))); }
    }

    const tap = url.pathname.match(/^\/t\/([A-Za-z0-9._-]+)$/);
    if (tap) {
      // Opening a link changes nothing (mail scanners open links). The button does the one thing, once.
      try {
        if (!post) return send(res, 200, linkPage(c, tap[1], (await openLink(db, tap[1])).what), setLang);
        return send(res, 200, linkDonePage(c, await useLink(db, tap[1])), setLang);
      } catch (e) {
        if (!(e instanceof AccountError)) throw e;
        return send(res, 400, linkPage(c, tap[1], undefined, e.message), setLang);
      }
    }
    if (url.pathname === '/join') {
      if (!post) return send(res, 200, joinPage(c, url.searchParams.get('code') ?? ''), setLang);
      const f = await form(req), code = f.get('code') ?? '';
      try {
        const joined = await acceptInvite(db, code, { name: (f.get('name') ?? '').trim(), password: f.get('password') ?? '', consent: f.get('consent') === 'yes', language: lang });
        const [me] = await new TenantDal(db, joined.tenantId).find<{ email: string }>('profiles', { id: joined.profileId });
        const token = await login(db, me.email, f.get('password') ?? '');
        return redirect(res, '/inbox', { 'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}` });
      } catch (e) {
        if (!(e instanceof AccountError)) throw e;
        return send(res, 400, joinPage(c, code, t(lang, 'join.invalid')));
      }
    }

    let a: Actor;
    try { a = await authenticate(db, jar[COOKIE] ?? ''); }
    catch {
      // Back from Google's consent screen with no session (the browser kept the cookie for another address, or the session ran out): sign in once and carry on.
      if (!post && /^\/settings\//.test(url.pathname)) console.log(`A visit to ${url.pathname} arrived with no signed-in session, so it was sent to sign in first.`);
      return redirect(res, !post && /^\/settings\//.test(url.pathname) ? `/login?next=${encodeURIComponent(url.pathname + url.search)}` : '/login');
    }
    c.paused = await allPaused(a.dal); c.admin = a.role === 'admin'; // one banner on every page while everything automatic is paused
    if (url.pathname === '/logout' && post) {
      await logout(a);
      return redirect(res, '/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Max-Age=0` });
    }
    if (url.pathname === '/') return redirect(res, '/inbox');
    // The live channel: topic names only, no data. The page then asks for itself as this person, so every permission check still applies.
    if (!post && url.pathname === '/events') { startLive(); return liveConnect(res, a.dal.tenantId, a.profileId, (f) => req.on('close', f)); }

    const tab = url.pathname.slice(1);
    try {
      if (!post && url.pathname === '/inbox') {
        const kind = url.searchParams.get('done'), id = url.searchParams.get('id') ?? '';
        const flash: Flash | undefined = kind && ['approved', 'rejected', 'edited'].includes(kind) && new RegExp(`^${UUID}$`).test(id) ? { kind, id } : undefined;
        const ok = url.searchParams.get('ok');
        const note: Flash | undefined = flash ?? (ok === 'inbox.groupDone' || ok === 'plan.done' ? { ok: t(lang, ok, { n: String(Number(url.searchParams.get('n')) || 0) }) } : ok === 'members.offerAccepted' || ok === 'inbox.mem.done' || ok === 'inbox.task.closed' ? { ok: t(lang, ok) } : undefined);
        return send(res, 200, inboxPage(c, await inbox(a), note, { ...(await extras(a)), all: url.searchParams.get('all') === '1', one: url.searchParams.get('one') === '1' || url.searchParams.has('at'), at: Number(url.searchParams.get('at')) || 0 }), setLang);
      }
      if (post && url.pathname === '/chat/transcribe') {
        // Voice input: a recording in, the words out (JSON). The cookie is SameSite=Lax (not sent on a post from another site) and only an audio content type is accepted, so another site cannot post here.
        const json = (status: number, body: object) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
        try {
          const chunks: Buffer[] = []; let size = 0;
          for await (const ch of req) { size += (ch as Buffer).length; if (size > MAX_AUDIO) throw new AccountError('That recording is too long. Try a shorter one.'); chunks.push(ch as Buffer); }
          return json(200, { text: await transcribe(a, Buffer.concat(chunks), String(req.headers['content-type'] ?? '')) });
        } catch (e) {
          if (e instanceof AccountError) return json(400, { error: e.message });
          return json(500, { error: `Something went wrong. Reference: ${await report(a, e)}` });
        }
      }
      if (post && url.pathname === '/settings/export') {
        const x = await exportAll(a); // admin with two-step sign-in only; audited; a download, nothing is shown on a page
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${x.filename}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return void res.end(x.json);
      }
      if (!post && url.pathname !== '/inbox') c.waiting = await waiting(a);
      if (!post) c.helpersNeed = await helpersNeedCount(a.dal); // the number on the Helpers tab: helpers with a job that did not finish
      if (['chat', 'business', 'memory', 'operations', 'settings', 'helpers'].includes(tab) || /^(chat|business|memory|operations|settings|jobs|helpers)\//.test(url.pathname.slice(1))) {
        const r = await tabRoute({ a, c, url, post, req, form: () => form(req), deps, storage });
        if (r && 'file' in r) { res.writeHead(200, { 'content-type': r.file.type, 'content-disposition': `${r.file.inline ? 'inline' : 'attachment'}; filename="${r.file.name.replace(/[^\w.\- ]+/g, '_')}"`, 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox", 'cache-control': 'private, no-store' }); return void res.end(r.file.bytes); }
        if (r) return 'to' in r ? redirect(res, r.to) : send(res, r.status, r.html, pageHeaders(r.html, setLang));
      }

      if (url.pathname === '/inbox/memory/approve-routine' && post) {
        try { await approveRoutineAct(a); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }
      const act = url.pathname.match(new RegExp(`^/inbox/action/(${UUID})/(done|take)$`));
      if (act && post) {
        try { if (act[2] === 'done') await completeAction(a, act[1]); else await assignAction(a, act[1], a.profileId); }
        catch (e) { return send(res, 400, inboxPage(c, await inbox(a), { error: e instanceof Error ? e.message : 'That did not work.' }, await extras(a))); }
        return redirect(res, '/inbox');
      }
      if (url.pathname === '/inbox/memory/approve-selected' && post) {
        try { await approveSelectedAct(a, (await form(req)).getAll('id')); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }
      if (url.pathname === '/inbox/tidy/archive-all' && post) {
        try { await tidyAllAct(a, 'archive'); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }
      const say = url.pathname.match(new RegExp(`^/inbox/alert/(${UUID})/say$`));
      if (say && post) {
        try {
          const [al] = await a.dal.find<{ key: string; link: string | null; status: string }>('loop_alerts', { id: say[1] });
          const thread = al?.link ? CHAT_LINK.exec(al.link)?.[1] : undefined;
          if (!al || al.status !== 'open' || !thread) throw new AccountError('That alert has nothing to send to.');
          const f = await form(req), pick = actsFor(al.key, al.link).find((x) => x.key === f.get('act')), text = (pick?.text ?? String(f.get('text') ?? '')).trim().slice(0, 500);
          if (!text) throw new AccountError('Say what the helper should do.');
          await sendChat(a, deps, text, thread); // the same as typing it in that chat: the helper's draft waits for Do it there
          await resolveAlert(a, say[1], 'done');
        } catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }
      const alert = url.pathname.match(new RegExp(`^/inbox/alert/(${UUID})/(done|snooze|dismiss)$`));
      if (alert && post) {
        try { await resolveAlert(a, alert[1], alert[2] as 'done' | 'snooze' | 'dismiss'); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox');
      }
      const task = url.pathname.match(new RegExp(`^/inbox/task/(${UUID})/(done|candidate|override)$`));
      if (task && post) {
        try { await taskAct(a, storage, req, task[1], task[2], () => form(req)); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.task.closed');
      }
      const sn = url.pathname.match(new RegExp(`^/inbox/snooze/(approval|alert)/(${UUID})$`));
      if (sn && post) {
        try { await snooze(a, sn[1] as 'approval' | 'alert', sn[2], (await form(req)).get('when') ?? ''); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox');
      }
      const work = url.pathname.match(new RegExp(`^/inbox/work/(${UUID})/([\\w-]+)$`));
      if (work && post) {
        try { await workAct(a, work[1], work[2], await form(req)); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }
      const mem = url.pathname.match(new RegExp(`^/inbox/memory/(${UUID})/(approve|reject|keep|affected|archive|keepit)$`));
      if (mem && post) {
        try { await memoryAct(a, mem[1], mem[2], await form(req)); }
        catch (e) {
          if (!(e instanceof AccountError)) throw e;
          return send(res, 400, inboxPage(c, await inbox(a), { error: e.message }, await extras(a)));
        }
        return redirect(res, '/inbox?ok=inbox.mem.done');
      }

      const backSeen = url.pathname.match(new RegExp(`^/inbox/away/seen/(${UUID})$`));
      if (backSeen && post) { await seenBack(a, backSeen[1]); return redirect(res, '/inbox'); }
      if (url.pathname === '/inbox/plan/do' && post) {
        // Each ticked item is checked again against what this person may decide now, then done through its own client's ordinary "Do it".
        const ticked = new Set((await form(req)).getAll('id'));
        const mine = (await planItems(a, (await inbox(a)).map((x) => x.ap))).filter((p) => ticked.has(p.approvalId));
        let n = 0; const why: string[] = [];
        for (const p of mine) { try { await doIt(a, p.threadId, p.approvalId, deps.sender); n++; } catch (e) { if (!(e instanceof AccountError)) throw e; why.push(`${p.client}: ${e.message}`); } }
        if (why.length) return send(res, 400, inboxPage(c, await inbox(a), { error: t(lang, 'plan.partial', { n, m: why.length, why: why.slice(0, 3).join(' ') }) }, await extras(a)));
        return redirect(res, `/inbox?ok=plan.done&n=${n}`);
      }
      if (url.pathname === '/approvals/approve-group' && post) {
        // Each item is checked again and approved on its own, so every one is audited; anything not safe for bulk is skipped.
        let n = 0;
        for (const id of (await form(req)).getAll('id')) {
          if (!new RegExp(`^${UUID}$`).test(id)) continue;
          const ap = await getApproval(a.dal, id).catch(() => null);
          if (!ap || ap.status === 'approved' || ap.status === 'rejected' || !bulkSafe(ap)) continue;
          try { await approve(a, id); n++; } catch (e) { if (!(e instanceof AccountError)) throw e; }
        }
        return redirect(res, `/inbox?ok=inbox.groupDone&n=${n}`);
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
        const [doc] = await a.dal.find<{ type: string; filename: string; file_path: string; transcript: string | null }>('source_documents', { id: s[1] });
        if (!doc) return send(res, 404, errorPage(c, 'We could not find that source.', await report(a, new AccountError('404'))));
        const text = ['text', 'eml', 'xlsx'].includes(doc.type) || doc.transcript ? sourceOf(doc, await readFile(join(storage.root, doc.file_path))).text : undefined;
        return send(res, 200, sourcePage(c, doc.filename, text, !!doc.transcript), setLang);
      }
      return send(res, 404, errorPage(c, 'We could not find that page.', await report(a, new AccountError('404'))));
    } catch (e) {
      const ref = await report(a, e);
      return e instanceof AccountError ? send(res, 400, errorPage(c, e.message, ref)) : send(res, 500, errorPage(c, SORRY, ref));
    }
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return void res.end('ok'); } // for the host's restart check; no data, no session
    handle(req, res).catch(async (e) => { const ref = await report(undefined, e); if (!res.headersSent) send(res, 500, errorPage({ lang: 'en', path: '/' }, SORRY, ref)); else res.end(); });
  };
}

export const listen = (db: Queryable, storage: Storage, port = 0, deps?: ChatDeps): Promise<Server> =>
  new Promise((ok) => {
    const s = createServer(createApp(db, storage, deps));
    s.on('close', stopLive);
    // Scheduled mailbox pulls run only when MAIL_POLL_SECONDS is set (the interval is TBD, so there is no default).
    const secs = pollSeconds(), assist = deps?.assist;
    if (secs && assist) s.on('close', startPolling(db, { st: storage, assist, router: pendingRouter, jev: deps.jev, drafter: deps.drafter, writer: deps.writer, quoter: deps.quoter }, secs));
    // Scheduled reads of picked files and calendars run only when WORKPLACE_SYNC_SECONDS is set (default every 15 minutes, set 10 Nov 2026).
    const fsecs = Number(process.env.WORKPLACE_SYNC_SECONDS ?? WORKPLACE_SYNC_SECONDS);
    if (fsecs > 0 && assist) s.on('close', startFileSync(db, { st: storage, assist, router: pendingRouter, jev: deps.jev }, fsecs));
    // The daily digest goes out only when a mail server is set (SMTP_HOST, SMTP_FROM) and the public address is known, for the links in it.
    const sender = smtpSender(), base = (process.env.PUBLIC_BASE_URL ?? process.env.OAUTH_REDIRECT_BASE_URL)?.replace(/\/$/, '');
    if (sender && base) s.on('close', startDigests(db, sender, base));
    // Every minute, runs whose wait is over carry on: a pause that ran out, an approval that was decided, a task that was closed.
    {
      const d = deps ?? realDeps(storage);
      const sweep = setInterval(() => {
        void (async () => {
          for (const id of await listTenantIds(db)) {
            const dal = new TenantDal(db, id);
            beat(dal.tenantId); // the Helpers tab says when the background pass last visited
            if (await allPaused(dal)) continue; // the big red button: nothing automatic runs
            await runLoops(dal, d).catch(() => 0); // the helpers' recurring checks put alerts in the Inbox; they never send or change anything
            await sweepGoals(dal).catch(() => 0); // a goal that slips raises one alert a week
            await sweepChainOften(dal).catch(() => 0); // the next step of an order is prepared for one tap; nothing is sent
            await fileNewOften(dal).catch(() => 0); // the Admin helper gives anything new its unique code and its place
            await monthPackOften(dal).catch(() => false); // in the first days of a month: last month's pack is ready (an alert, nothing more)
            await proposePricesOften(dal).catch(() => 0); // prices read from documents wait for a person as one card each
            await proposeLessonsOften(dal, d.jev).catch(() => 0); // the same kind of change made again and again becomes one proposal for a person
            await sweepQuietOften(dal).catch(() => 0); // an approved quote met by silence gets a follow-up drafted for one tap; nothing is sent
            await sweepRepeatsOften(dal).catch(() => 0); // the same order as last time, when a rule or a regular client's own pattern says it is due: a preview, never final
            await sweepRenewalsOften(dal).catch(() => 0); // an agreement on record that is about to end: a note asking to renew is prepared (client) or put in the Inbox (supplier)
            await sweepChasesOften(dal).catch(() => 0); // a supplier who has not answered, a regular client gone quiet: a nudge is prepared for one tap; nothing is sent
            await escalateOverdue(dal).catch(() => []); // past its deadline an approval escalates to a person; it is never approved by itself
            await sweepRuns(dal, productionExecutors(dal, { jev: d.jev, writer: d.writer, st: storage })).catch(() => 0);
            if (d.team) await runQueued(dal, d.team).catch(() => 0); // helpers' jobs left waiting (a restart, say) are started side by side
          }
        })().catch(() => undefined);
      }, 60_000);
      sweep.unref();
      s.on('close', () => clearInterval(sweep));
    }
    s.listen(port, process.env.HOST ?? '127.0.0.1', () => ok(s)); // HOST=0.0.0.0 inside a container; the public address is the proxy's, never this one
  });
