import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { onboardingSteps } from '../accounts/onboarding.ts';
import { acceptRoleOffer, adminWarning, AccountError, changeRole, confirmMfa, invite, reinstate, startMfa, suspend, visibleAssignments, type Actor, type Role } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { AGENT_NAME, AGENTS, pausedAgents, setAgentPaused, type Pausable } from '../agents/core.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import { choose, messages, newThread, pending, send, thread, threads, type ChatDeps } from '../chat/chat.ts';
import { FLAGS, isEnabled } from '../config/flags.ts';
import { listConnections, revoke } from '../integrations/integrations.ts';
import type { Storage } from '../extraction/extract.ts';
import { approveItem, correct, listItems, REASONS, rejectItem, resolveAffected, resolveConflict, setMemoryApprovalAccess, uploadDocument, verifyDocument, type Item, type Reason, type MemoryAccess, type Tier } from '../memory/memory.ts';
import { firstRun, setPriceMoveThreshold, workspace } from '../strategy/strategy.ts';
import { operationsPage, operationsView } from './operations.ts';
import { requestWorkflowActivation, rollback, viewVersion } from '../workflows/engine.ts';
import { t } from './i18n.ts';
import type { Ctx } from './pages.ts';
import { businessPage, chatPage, inviteDonePage, memoryPage, settingsPage, type BusinessView, type MemoryView, type ItemView, type Notice, type SettingsView, type WorkflowView } from './tab-pages.ts';

// Routes and data for Chat, Business and Settings. Every change goes through the existing service functions,
// which check the role, enforce the rules and write the audit log; nothing here writes to the database directly.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MAX_UPLOAD = 10_000_000;
export interface Route { a: Actor; c: Ctx; url: URL; post: boolean; req: IncomingMessage; form: () => Promise<URLSearchParams>; deps: ChatDeps; storage: Storage }
export type Reply = { status: number; html: string } | { to: string };

const OK_KEYS = ['diagram.made', 'settings.saved', 'wf.asked', 'wf.rolledBack', 'members.roleChanged', 'members.roleOffered', 'members.suspended', 'members.reinstated', 'members.offerAccepted', 'mfa.enabled', 'agents.nowPaused', 'agents.nowOn', 'conn.revoked', 'mem.verified', 'mem.corrected', 'mem.correctionAsked'];
const pausable = (k: string): k is Pausable => k === 'observer' || (AGENTS as readonly string[]).includes(k);
const agentKey = (k: string) => (k === 'customer_service' ? 'service' : k);
const done = (path: string, key: string, agent?: string): Reply => ({ to: `${path}?ok=${key}${agent ? `&agent=${agent}` : ''}` });

function notice(r: Route): Notice | undefined {
  const key = r.url.searchParams.get('ok'), agent = r.url.searchParams.get('agent') ?? '';
  if (!key || !OK_KEYS.includes(key)) return undefined;
  return { ok: t(r.c.lang, key, { agent: pausable(agent) ? t(r.c.lang, `agent.${agentKey(agent)}`) : '' }) };
}

// --- multipart upload, with the platform parser ---------------------------------------------------
async function upload(r: Route): Promise<FormData> {
  const len = Number(r.req.headers['content-length']);
  if (!(len > 0)) throw new AccountError(t(r.c.lang, 'chat.noFile'));
  if (len > MAX_UPLOAD) throw new AccountError(t(r.c.lang, 'chat.tooBig'));
  return new Request('http://x/', { method: 'POST', headers: { 'content-type': r.req.headers['content-type'] ?? '' }, body: Readable.toWeb(r.req) as ReadableStream, duplex: 'half' } as RequestInit).formData();
}

// --- views ------------------------------------------------------------------------------------------
async function chatView(a: Actor, threadId: string | null = null) {
  const current = threadId ? await thread(a, threadId) : null;
  return {
    messages: (await messages(a, threadId)).map((m) => ({ role: m.role, content: m.content, label: m.label, agent: m.agent })), choose: (await pending(a, threadId)) === 'choose',
    threads: (await threads(a)).map((x) => ({ id: x.id, title: x.title, agent: x.agent })),
    current: { id: threadId, title: current?.title ?? null, agent: current?.agent ?? null }, agents: [...AGENTS],
  };
}

const day = (d: unknown) => (d == null ? null : new Date(d as string).toISOString().slice(0, 10));
const fmt = (v: unknown): string => v == null ? '' : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k.replace(/_/g, ' ')}: ${fmt(x)}`).join(', ') : String(v);
const sourceLink = (ref: string) => { const m = ref.match(new RegExp(`^source_document:(${UUID})$`)); return m ? `/sources/${m[1]}` : null; };
const itemView = (i: Item): ItemView => ({
  id: i.id, type: i.type, label: i.type === 'document' ? (i.field ?? '') : [i.entity_key, i.field].filter(Boolean).join(' · '),
  value: i.type === 'document' ? '' : [fmt(i.value), i.currency, i.unit ? `per ${i.unit}` : ''].filter(Boolean).join(' '),
  trust: i.trust_level, tier: i.risk_tier, restricted: i.restricted, source: sourceLink(i.source_reference),
  valid: i.valid_from || i.valid_to ? `${day(i.valid_from) ?? '…'} – ${day(i.valid_to) ?? '…'}` : null,
});

async function businessView(a: Actor, c: Ctx): Promise<BusinessView> {
  const paused = await pausedAgents(a);
  const byLabel = new Map(AGENTS.map((g) => [AGENT_NAME[g].replace(/ agent$/, ''), g]));
  const nodes = (await workspace(a)).nodes.map((n) => {
    const g = n.kind === 'department' ? byLabel.get(n.label) : undefined;
    return { id: n.id, label: n.label, kind: n.kind, status: g && paused.includes(g) ? 'paused' : n.status, unverified: n.label_tag !== null, evidence: n.evidence.length, links: n.links };
  });
  const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
  const by = (x: string) => x.startsWith('agent:') ? t(c.lang, `agent.${x.slice(6)}`) : names.get(x) ?? t(c.lang, 'agent.person');
  const agentWf = new Set(Object.values(AGENT_NAME));
  const seen = await visibleAssignments(a);
  const wfs = (await a.dal.find<{ id: string; name: string; active_version_id: string | null; dry_run: boolean }>('workflows'))
    .filter((w) => !agentWf.has(w.name) && (seen === null || seen.some((s) => s.kind === 'workflow' && s.ref === w.id)));
  const workflows: WorkflowView[] = [];
  for (const w of wfs) {
    const vs = (await a.dal.find<{ id: string; version: number; status: string; created_by: string }>('workflow_versions', { workflow_id: w.id })).sort((x, y) => y.version - x.version);
    const live = vs.find((v) => v.id === w.active_version_id);
    const draft = vs.find((v) => v.status === 'draft' && (!live || v.version > live.version));
    const show = draft ?? live ?? vs[0];
    let shown: WorkflowView['shown'] = null, problem: string | null = null;
    if (show) {
      try { const v = await viewVersion(a.dal, show.id); shown = { version: v.version, planText: v.plan.text, steps: v.diagram.nodes.map((x) => ({ kind: x.kind, label: x.label, approval: x.needs_approval })), changes: v.changes }; }
      catch (e) { problem = e instanceof AccountError ? e.message : t(c.lang, 'wf.notLive'); }
    }
    const back = live && vs.find((v) => v.status === 'retired' && v.version < live.version);
    workflows.push({ id: w.id, name: w.name, liveVersion: live?.version ?? null, practice: w.dry_run, problem, shown, versions: vs.map((v) => ({ version: v.version, status: v.status, by: by(v.created_by) })), rollbackTo: back?.version ?? null, draftVersionId: draft?.id ?? null });
  }
  return { admin: a.role === 'admin', nodes, agents: [...AGENTS, 'observer' as const].map((k) => ({ key: agentKey(k), paused: paused.includes(k) })), workflows };
}

// Business > Memory: every current item the person may see, narrowed by what they typed. Search is plain matching on the key, field and value.
async function memoryView(a: Actor, url: URL): Promise<MemoryView> {
  const get = (k: string) => url.searchParams.get(k) ?? '';
  const filter = { q: get('q').trim().slice(0, 200), type: get('type'), trust: get('trust'), tier: get('tier') };
  const q = filter.q.toLowerCase();
  const items = (await listItems(a, { status: 'current' })).filter((i) =>
    (!filter.type || i.type === filter.type) && (!filter.trust || i.trust_level === filter.trust) && (!filter.tier || i.risk_tier === filter.tier)
    && (!q || [i.entity_key, i.field, fmt(i.value)].join(' ').toLowerCase().includes(q)));
  const conflicts = [];
  for (const row of await a.dal.find<{ id: string; memory_item_id: string; other_item_id: string | null }>('inbox_items', { kind: 'conflict', status: 'open' })) {
    const both = (await Promise.all([row.memory_item_id, row.other_item_id].map((id) => id ? listItems(a, { id }) : []))).flat();
    if (both.length === 2) conflicts.push({ id: row.id, items: both.map(itemView) });
  }
  return { admin: a.role === 'admin', filter, conflicts, items: items.map(itemView) };
}

async function settingsView(a: Actor, mfaSecret?: string): Promise<SettingsView> {
  const org = await getOrganisation(a);
  const s = (org?.settings ?? {}) as { memory_approval?: MemoryAccess; margin_threshold?: number | null; price_move_threshold?: number | null };
  const roles = new Map((await a.dal.find<{ profile_id: string; role: string }>('memberships')).map((m) => [m.profile_id, m.role]));
  return {
    admin: a.role === 'admin', mfaEnabled: a.mfaEnabled, mfaSecret, warning: await adminWarning(a.dal),
    members: (await a.dal.find<{ id: string; name: string; email: string; status: string }>('profiles')).map((p) => ({ ...p, role: roles.get(p.id) ?? 'employee', me: p.id === a.profileId })),
    memoryAccess: s.memory_approval ?? 'any_employee', margin: s.margin_threshold ?? null, priceMove: s.price_move_threshold ?? null,
    languages: (org?.languages as string[] | undefined) ?? ['en'],
    connections: await listConnections(a.dal),
    flags: await Promise.all(FLAGS.map(async (flag) => ({ flag, enabled: await isEnabled(a.dal, flag) }))), at: new Date(),
    onboarding: await onboardingSteps(a),
  };
}

// --- routes ------------------------------------------------------------------------------------------
const num = (raw: string | null, c: Ctx) => {
  if (!raw?.trim()) return null;
  const p = Number(raw);
  if (!Number.isFinite(p) || p < 0) throw new AccountError(t(c.lang, 'margin.bad'));
  return Number((p / 100).toFixed(6));
};

export async function tabRoute(r: Route): Promise<Reply | undefined> {
  const { a, c, url } = r, p = url.pathname, id = (m: RegExpMatchArray | null) => m?.[1] ?? '';
  const thr = p.match(new RegExp(`^/chat/t/(${UUID})(?:/(send|choose))?$`));
  const page = async (tab: 'chat' | 'business' | 'memory' | 'operations' | 'settings', n?: Notice, status = 200): Promise<Reply> => ({
    status, html: tab === 'operations' ? operationsPage(c, await operationsView(a, c)) : tab === 'memory' ? memoryPage(c, await memoryView(a, url), n) : tab === 'chat' ? chatPage(c, await chatView(a, thr?.[1] ?? null), n) : tab === 'business' ? businessPage(c, await businessView(a, c), n) : settingsPage(c, await settingsView(a), n),
  });
  const tab = p.slice(1) as 'chat' | 'business' | 'memory' | 'operations' | 'settings';
  if (!r.post && thr && !thr[2]) { try { return await page('chat', notice(r)); } catch (e) { if (e instanceof AccountError) return { to: '/chat' }; throw e; } }
  if (!r.post && p === '/business/memory') return { to: '/memory' };
  if (!r.post) return ['chat', 'business', 'memory', 'operations', 'settings'].includes(tab) ? page(tab, notice(r)) : undefined;
  const home = (['chat', 'business', 'memory', 'settings'] as const).find((x) => p.startsWith(`/${x}/`));
  if (!home) return undefined;
  try {
    if (p === '/chat/new') { const f = await r.form(); return { to: `/chat/t/${await newThread(a, { title: f.get('title') ?? '', agent: f.get('agent') || null })}` }; }
    if (thr?.[2] === 'send') { await send(a, r.deps, (await r.form()).get('text') ?? '', thr[1]); return { to: `/chat/t/${thr[1]}` }; }
    if (thr?.[2] === 'choose') { await choose(a, r.deps, (await r.form()).get('agent') ?? '', thr[1]); return { to: `/chat/t/${thr[1]}` }; }
    if (p === '/chat/send') { await send(a, r.deps, (await r.form()).get('text') ?? ''); return { to: '/chat' }; }
    if (p === '/chat/choose') { await choose(a, r.deps, (await r.form()).get('agent') ?? ''); return { to: '/chat' }; }
    if (p === '/chat/upload') {
      const file = (await upload(r)).get('file');
      if (!(file instanceof File) || !file.name) throw new AccountError(t(c.lang, 'chat.noFile'));
      const u = await uploadDocument(a, r.storage, r.deps.jev, { filename: basename(file.name), bytes: Buffer.from(await file.arrayBuffer()) });
      const item = (await listItems(a, { id: u.id }))[0];
      return page('chat', { ok: t(c.lang, u.duplicate ? 'chat.uploadedAgain' : 'chat.uploaded', { name: file.name, trust: t(c.lang, `trust.${item.trust_level}`) }) });
    }
    if (p === '/business/setup') { await firstRun(a, (await r.form()).get('prompt') ?? ''); return done('/business', 'diagram.made'); }
    let m = p.match(/^\/business\/agents\/(\w+)\/(pause|resume)$/);
    if (m) {
      const key = m[1] === 'service' ? 'customer_service' : m[1];
      if (!pausable(key)) throw new AccountError('unknown agent');
      await setAgentPaused(a, key, m[2] === 'pause');
      return done('/business', m[2] === 'pause' ? 'agents.nowPaused' : 'agents.nowOn', key);
    }
    m = p.match(new RegExp(`^/memory/(${UUID})/(verify|correct)$`));
    if (m) {
      try {
        if (m[2] === 'verify') { await verifyDocument(a, id(m)); return done('/memory', 'mem.verified'); }
        const f = await r.form(), raw = (f.get('value') ?? '').trim(), reason = f.get('reason') as Reason;
        if (!raw) throw new AccountError(t(c.lang, 'mem.needValue'));
        if (!REASONS.includes(reason)) throw new AccountError(t(c.lang, 'mem.needReason'));
        let value: unknown = raw;
        try { value = JSON.parse(raw); } catch { /* plain text */ }
        const res = await correct(a, r.deps.jev, id(m), { value, reason, note: f.get('note')?.trim() || undefined });
        return done('/memory', res.status === 'current' ? 'mem.corrected' : 'mem.correctionAsked');
      } catch (e) { if (e instanceof AccountError) return page('memory', { error: e.message }, 400); throw e; }
    }
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/rollback$`));
    if (m) { await rollback(a, id(m)); return done('/business', 'wf.rolledBack'); }
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/activate$`));
    if (m) {
      const version = (await r.form()).get('version') ?? '';
      if (!(await a.dal.find('workflow_versions', { id: version, workflow_id: id(m) })).length) throw new AccountError('no such version');
      await requestWorkflowActivation(a, version);
      return done('/business', 'wf.asked');
    }
    if (p === '/settings/mfa/start') return { status: 200, html: settingsPage(c, await settingsView(a, await startMfa(a))) };
    if (p === '/settings/mfa/confirm') { await confirmMfa(a, ((await r.form()).get('code') ?? '').trim()); return done('/settings', 'mfa.enabled'); }
    if (p === '/settings/offer/accept') { await acceptRoleOffer(a); return { to: '/inbox?ok=members.offerAccepted' }; }
    if (p === '/settings/invite') {
      const f = await r.form(), email = (f.get('email') ?? '').trim(), role = f.get('role');
      if (role !== 'admin' && role !== 'employee') throw new AccountError('Choose a role.');
      return { status: 200, html: inviteDonePage(c, email, await invite(a, email, role)) };
    }
    m = p.match(new RegExp(`^/settings/members/(${UUID})/(role|suspend|reinstate)$`));
    if (m) {
      if (m[2] === 'suspend') { await suspend(a, id(m)); return done('/settings', 'members.suspended'); }
      if (m[2] === 'reinstate') { await reinstate(a, id(m)); return done('/settings', 'members.reinstated'); }
      const role = (await r.form()).get('role');
      if (role !== 'admin' && role !== 'employee') throw new AccountError('Choose a role.');
      return done('/settings', (await changeRole(a, id(m), role as Role)) === 'offered' ? 'members.roleOffered' : 'members.roleChanged');
    }
    m = p.match(new RegExp(`^/settings/connections/(${UUID})/revoke$`));
    if (m) { await revoke(a, id(m)); return done('/settings', 'conn.revoked'); }
    if (p === '/settings/approval') { await setMemoryApprovalAccess(a, (await r.form()).get('access') as MemoryAccess); return done('/settings', 'settings.saved'); }
    if (p === '/settings/thresholds') {
      const f = await r.form(), cur = await settingsView(a);
      const [margin, move] = [num(f.get('margin'), c), num(f.get('move'), c)];
      if (margin !== cur.margin) await setMarginThreshold(a, margin);
      if (move !== cur.priceMove) await setPriceMoveThreshold(a, move);
      return done('/settings', 'settings.saved');
    }
    if (p === '/settings/languages') {
      const langs = (await r.form()).getAll('lang').filter((l, i, all) => ['en', 'ms', 'zh'].includes(l) && all.indexOf(l) === i);
      if (!langs.length) throw new AccountError(t(c.lang, 'lang.none'));
      await updateOrganisation(a, { languages: langs });
      return done('/settings', 'settings.saved');
    }
    return undefined;
  } catch (e) {
    if (!(e instanceof AccountError)) throw e;
    return page(home, { error: e.message }, 400);
  }
}

// --- memory items that need a person (shown in the Inbox) ------------------------------------------------
export const openOffer = async (a: Actor) =>
  (await a.dal.find<{ accepted_at: unknown; expires_at: Date }>('role_offers', { profile_id: a.profileId })).some((o) => !o.accepted_at && new Date(o.expires_at) > new Date());

export interface MemoryCard { id: string; kind: string; change: string; before: string; after: string; source: string | null; needsTier: boolean; keepIds: [string, string] | null }
type Row = { id: string; kind: string; memory_item_id: string; other_item_id: string | null; detail: { change?: string; before?: unknown; after?: unknown; source?: string; risk_tier?: string | null } };

// The same rules as the service functions: an employee sees these only if an admin allows it, only for items they may see,
// and never for an item they added themselves. Acting is still checked again by the service function.
export async function memoryInbox(a: Actor): Promise<MemoryCard[]> {
  const rows = await a.dal.find<Row>('inbox_items', { status: 'open' });
  const access = (((await getOrganisation(a))?.settings ?? {}) as { memory_approval?: MemoryAccess }).memory_approval;
  const out: MemoryCard[] = [];
  for (const r of rows) {
    const [item] = await listItems(a, { id: r.memory_item_id });
    if (!item || (a.role !== 'admin' && (access === 'admin_only' || (r.kind !== 'affected_by_correction' && item.author === a.profileId)))) continue;
    const d = r.detail;
    out.push({
      id: r.id, kind: r.kind, change: d.change ?? '', before: fmt(d.before), after: fmt(d.after), source: d.source ? sourceLink(d.source) : null,
      needsTier: r.kind === 'memory_approval' && !item.risk_tier, keepIds: r.kind === 'conflict' && r.other_item_id ? [r.memory_item_id, r.other_item_id] : null,
    });
  }
  return out;
}

export async function memoryAct(a: Actor, id: string, verb: string, f: URLSearchParams): Promise<void> {
  const tier = (f.get('tier') || undefined) as Tier | undefined;
  if (verb === 'approve') await approveItem(a, id, tier);
  else if (verb === 'reject') await rejectItem(a, id, f.get('note')?.trim() || undefined);
  else if (verb === 'keep') await resolveConflict(a, id, f.get('keep') ?? '', tier);
  else if (verb === 'affected') {
    const action = f.get('action');
    if (action !== 'requote' && action !== 'resend' && action !== 'no_action') throw new AccountError('Choose what should happen.');
    await resolveAffected(a, id, action);
  } else throw new AccountError('unknown action');
}
