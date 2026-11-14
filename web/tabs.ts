import { proposePricesAll } from '../extraction/priceproposal.ts';
import { handleUpload } from '../chat/meetings.ts';
import { contextUsage } from '../agents/context.ts';
import type { IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { appendAudit } from '../audit/audit.ts';
import { onboardingSteps } from '../accounts/onboarding.ts';
import { acceptRoleOffer, adminWarning, AccountError, changeRole, confirmMfa, invite, reinstate, requireAdmin, startMfa, suspend, visibleAssignments, type Actor, type Role } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { AGENT_NAME, AGENTS, allPaused, pausedAgents, setAgentPaused, setAllPaused, type Pausable } from '../agents/core.ts';
import { loopStates, setLoopOn } from '../agents/loops.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import { recentTasks } from '../agents/team.ts';
import { sttEnabled } from '../chat/transcribe.ts';
import { clientJobs, draftStatusUpdate, getJob, jobLinks, jobTimes, moveClient, whatBlocksClosing } from '../chat/jobs.ts';
import { LOST, broughtInBy, getClient, peopleWithAccess, pickUp, setClientEmail, setStages, shareClient, stageList, unshareClient } from '../chat/clients.ts';
import { draftText, addJob, addNote, bulkWaiting, prepareMessage, doAll, doIt, sendingOn, setSending, finishJob, listJobs, listNotes, listPayments, markPayment, checkPayment, notThis, paymentsNeedCheck, promoteNote, setPaymentsNeedCheck, waitingApprovals, markSupplierPaid } from '../chat/session.ts';
import { messages, send, sessions, startSession, thread, type ChatDeps } from '../chat/chat.ts';
import { activeRepeat, setRepeat, stopRepeat } from '../chat/repeat.ts';
import { sweepChases } from '../chat/chase.ts';
import { addJob as addHelperJob, dropJob, helpersView, setPriority, setWorkers } from '../agents/overview.ts';
import { helpersPage } from './helpers.ts';
import { FLAGS, isEnabled } from '../config/flags.ts';
import { listConnections, revoke } from '../integrations/integrations.ts';
import { availableFolders, connectMailbox, finishMailboxOAuth, listMailboxes, addTestMail, pullMailbox, pullOlder, setFolders, setSentFolders, type MailDeps } from '../integrations/mailbox.ts';
import { browse, finishConnectOAuth, startConnectOAuth, finishWorkplaceOAuth, listWorkplace, pickById, setPicks, startWorkplaceOAuth, syncAccount, type FilesDeps } from '../integrations/files.ts';
import { isOAuthProvider, startOAuth } from '../integrations/oauth.ts';
import { SIGN_IN_PROVIDERS } from '../config/asks.ts';
import { addSite, listSites, removeSite, setOpenWeb } from '../integrations/webpage.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import type { Storage } from '../extraction/extract.ts';
import { processPending } from '../ingestion/pipeline.ts';
import { addRule, listRules, removeRule, rescan, setCategories, SWITCHABLE, switchedOff } from '../memory/privacy.ts';
import { approveAllGeneral, approveItem, approveSelected, archiveDocument, correct, isExpired, listItems, proposeTidyUp, REASONS, rejectItem, resolveAffected, resolveConflict, restoreItem, setMemoryApprovalAccess, setTidyAfterDays, tidyAfterDays, tidyAll, tidyDecide, uploadDocument, verifyDocument, type Item, type Reason, type MemoryAccess, type Tier } from '../memory/memory.ts';
import { firstRun, setPriceMoveThreshold, workspace } from '../strategy/strategy.ts';
import { operationsView } from './operations.ts';
import { answerStep } from '../workflows/evidence.ts';
import { answerByHand, answerShadow } from '../workflows/shadow.ts';
import { answerCandidate, completeTask, overrideTask } from '../workflows/tasks.ts';
import { requestWorkflowActivation, rollback, setDryRun, viewVersion } from '../workflows/engine.ts';
import { isAgentWorkflow } from '../workflows/design.ts';
import { activity, activityPage } from './activity.ts';
import { filingCsv, filingJson, filingView, MONTH, monthView, previousMonth } from '../agents/filing.ts';
import { listFx, setFxRate } from '../agents/fx.ts';
import { getCompany, setCompany } from '../chat/company.ts';
import { quoteDoc, quotePage } from './quote.ts';
import { filingPage, monthPage } from './filing.ts';
import { moneyPage, moneyView } from './money.ts';
import { portalsPage, portalsView } from './portals.ts';
import { answerForm, declineForm, openForms } from '../chat/forms.ts';
import { requestStop } from '../portals/runner.ts';
import { viewFor, viewInput, viewShot } from '../portals/takeover.ts';
import { takeoverPage } from './takeoverpage.ts';
import { jobsView } from './jobcards.ts';
import { setComputerOn } from '../portals/computer.ts';
import { addPortal, decideRecipe, setPortalStatus, setPortalsOn } from '../portals/portals.ts';
import { addGoal, goalLabel, goalStatuses, removeGoal } from '../chat/goals.ts';
import { importPasted } from '../ingestion/csvimport.ts';
import { approve, delegate, requestModeChange, revokeDelegation, trustMeter } from '../approvals/approvals.ts';
import { computerLimit, dailyLimit, setComputerLimit, setDailyLimit, setUtcOffset, utcOffsetMinutes } from '../workflows/usage.ts';
import { buildDigest, digestText } from '../workflows/evidence.ts';
import { t } from './i18n.ts';
import type { Ctx } from './pages.ts';
import { businessPage, chatPage, inviteDonePage, memoryPage, settingsPage, jobPage, type BusinessView, type ChatView, type JobView, type MemoryView, type ItemView, type Notice, type SettingsView, type WorkflowView } from './tab-pages.ts';

// Routes and data for Chat, Business and Settings. Every change goes through the existing service functions,
// which check the role, enforce the rules and write the audit log; nothing here writes to the database directly.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MAX_UPLOAD = 10_000_000;
export interface Route { a: Actor; c: Ctx; url: URL; post: boolean; req: IncomingMessage; form: () => Promise<URLSearchParams>; deps: ChatDeps; storage: Storage }
export type Reply = { status: number; html: string } | { to: string } | { file: { name: string; bytes: Buffer; type: string; inline?: boolean } };

const OK_KEYS = ['goals.added', 'goals.removed', 'pause.nowOn', 'pause.nowOff', 'import.ready', 'trust.asked', 'away.set', 'away.ended', 'loops.nowOn', 'loops.nowOff', 'wf.turnedOn', 'wf.nowReal', 'wf.nowPractice', 'sites.added', 'sites.removed', 'chat.fileReceived', 'priv.saved', 'priv.ruleAdded', 'priv.ruleRemoved', 'diagram.made', 'settings.saved', 'wf.asked', 'wf.rolledBack', 'members.roleChanged', 'members.roleOffered', 'members.suspended', 'members.reinstated', 'members.offerAccepted', 'mfa.enabled', 'agents.nowPaused', 'agents.nowOn', 'conn.revoked', 'mail.connected', 'wp.connected', 'connect.done', 'wp.picksSaved', 'mail.foldersSaved', 'ops.asked', 'mem.verified', 'mem.corrected', 'mem.correctionAsked', 'mem.archived', 'mem.restored', 'mem.tidied'];
const pausable = (k: string): k is Pausable => (AGENTS as readonly string[]).includes(k);
const agentKey = (k: string) => k;
const HELPER_OK = ['helpers.added', 'helpers.updated', 'chase.done', 'chase.none'];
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
// Three faces of the Chat tab: the landing page (six newest sessions), the full list, and one session.
const RECENT = 6;
async function chatView(a: Actor, threadId: string | null, all = false, detail = false): Promise<ChatView> {
  const list = (await sessions(a)).map((x) => ({ id: x.id, title: x.title, last: x.last, agents: x.agents.map(agentKey), client: x.client }));
  if (threadId) {
    const th = await thread(a, threadId);
    const waiting = th.client_id ? await waitingApprovals(a, threadId) : await bulkWaiting(a, threadId);
    const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name])); // for what other people wrote in this chat
    const stages = await stageList(a);
    const client = th.client_id ? { requests: (await clientJobs(a, th.client_id)).map((j) => ({ id: j.id, reference: j.reference, title: j.title, stage: j.stage, status: j.status })), jobs: await listJobs(a, threadId), notes: (await listNotes(a, threadId)).map((n) => ({ id: n.id, text: String(n.value) })), access: a.role === 'admin' ? await peopleWithAccess(a, th.client_id) : [], payments: await listPayments(a, threadId), by: await broughtInBy(a, th.client_id), repeat: await activeRepeat(a.dal, th.client_id).then((r) => (r ? { every: r.every_days, monthDay: r.month_day, next: new Date(r.next_on).toISOString().slice(0, 10) } : null)), admin: a.role === 'admin', email: (await a.dal.find<{ email: string | null }>('counterparties', { id: th.client_id }))[0]?.email ?? null, stage: (await getClient(a, th.client_id)).stage ?? stages[0], stages: [...stages, LOST], undo: await undoTarget(a, th.client_id), people: a.role === 'admin' ? (await a.dal.find<{ id: string; name: string }>('profiles')).filter((p) => p.id !== a.profileId).map((p) => ({ id: p.id, name: p.name })) : [] } : undefined;
    return { mode: detail ? 'client' : 'session', voice: sttEnabled(), sessions: list, hasMore: false, current: { id: threadId, title: th.title, client, context: await contextUsage(a, threadId) },
      messages: await Promise.all((await messages(a, threadId)).map(async (m) => ({ role: m.role, content: m.content, label: m.label, agent: m.agent, by: m.role === 'user' && m.author && m.author !== a.profileId ? names.get(m.author) ?? null : null, waiting: m.approval_id && waiting.has(m.approval_id) ? m.approval_id : null, editText: m.approval_id && waiting.has(m.approval_id) && th.client_id ? await draftText(a, threadId, m.approval_id) : null, bulk: !th.client_id }))) };
  }
  return { mode: all ? 'all' : 'home', voice: false, sessions: all ? list : list.slice(0, RECENT), hasMore: !all && list.length > RECENT, current: { id: null, title: null, client: undefined }, messages: [] };
}

const day = (d: unknown) => (d == null ? null : new Date(d as string).toISOString().slice(0, 10));
const fmt = (v: unknown): string => v == null ? '' : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k.replace(/_/g, ' ')}: ${fmt(x)}`).join(', ') : String(v);
const sourceLink = (ref: string) => { const m = ref.match(new RegExp(`^source_document:(${UUID})$`)); return m ? `/sources/${m[1]}` : null; };
const itemView = (i: Item): ItemView => ({
  id: i.id, type: i.type, label: i.type === 'document' ? (i.field ?? '') : [i.entity_key, i.field].filter(Boolean).join(' · '),
  value: i.type === 'document' ? '' : [fmt(i.value), i.currency, i.unit ? `per ${i.unit}` : ''].filter(Boolean).join(' '),
  trust: i.trust_level, tier: i.risk_tier, restricted: i.restricted, source: sourceLink(i.source_reference),
  valid: i.valid_from || i.valid_to ? `${day(i.valid_from) ?? '…'} – ${day(i.valid_to) ?? '…'}` : null,
  state: i.status === 'retired' ? 'archived' : isExpired(i) ? 'expired' : 'live',
});

async function jobView(a: Actor, id: string): Promise<JobView> {
  const j = await getJob(a, id);
  const th = (await a.dal.find<{ id: string; client_id: string | null }>('chat_threads')).find((x) => x.client_id === j.counterparty_id);
  const links = await jobLinks(a, id);
  const pend = (await Promise.all(links.filter((l) => l.kind === 'approval').map((l) => a.dal.find<{ status: string }>('approvals', { id: l.ref })))).flat().filter((x) => x.status === 'pending' || x.status === 'escalated').length;
  const tm = await jobTimes(a, id);
  return { id, reference: j.reference, title: j.title, stage: j.stage, status: j.status, opened: day(j.opened_at)!, client: (await getClient(a, j.counterparty_id)).name, thread: th?.id ?? null,
    links: links.map((l) => ({ kind: l.kind, source: l.source, href: sourceLink(l.source) })), waiting: [...(await whatBlocksClosing(a, id)), ...(pend ? [`${pend} draft${pend === 1 ? '' : 's'} waiting for a person to approve.`] : [])],
    times: Object.entries(tm.perStage).map(([stage, ms]) => ({ stage, ms })), total: tm.total };
}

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
      try { const v = await viewVersion(a.dal, show.id); shown = { version: v.version, planText: v.plan.text, steps: v.diagram.nodes.map((x) => ({ kind: x.kind, label: x.label, approval: x.needs_approval, notes: x.notes })), changes: v.changes }; }
      catch (e) { problem = e instanceof AccountError ? e.message : t(c.lang, 'wf.notLive'); }
    }
    const back = live && vs.find((v) => v.status === 'retired' && v.version < live.version);
    workflows.push({ trust: live && !isAgentWorkflow(w.name) ? await trustMeter(a.dal, w.id) : null, id: w.id, name: w.name, liveVersion: live?.version ?? null, practice: w.dry_run, problem, shown, versions: vs.map((v) => ({ version: v.version, status: v.status, by: by(v.created_by) })), rollbackTo: back?.version ?? null, draftVersionId: draft?.id ?? null });
  }
  return { admin: a.role === 'admin', nodes, agents: [...AGENTS].map((k) => ({ key: agentKey(k), paused: paused.includes(k) })), workflows, team: a.role === 'admin' ? await recentTasks(a.dal) : [], loops: await loopStates(a) };
}

// Business > Memory: every current item the person may see, narrowed by what they typed. Search is plain matching on the key, field and value.
const MEMORY_PAGE = 200;
async function memoryView(a: Actor, url: URL): Promise<MemoryView> {
  const get = (k: string) => url.searchParams.get(k) ?? '';
  const filter = { q: get('q').trim().slice(0, 200), type: get('type'), trust: get('trust'), tier: get('tier') };
  const q = filter.q.toLowerCase();
  const archived = get('show') === 'archived';
  const items = (await listItems(a, { status: archived ? 'retired' : 'current' })).filter((i) =>
    (!filter.type || i.type === filter.type) && (!filter.trust || i.trust_level === filter.trust) && (!filter.tier || i.risk_tier === filter.tier)
    && (!q || [i.entity_key, i.field, fmt(i.value)].join(' ').toLowerCase().includes(q)));
  const conflicts = [];
  for (const row of await a.dal.find<{ id: string; memory_item_id: string; other_item_id: string | null }>('inbox_items', { kind: 'conflict', status: 'open' })) {
    const both = (await Promise.all([row.memory_item_id, row.other_item_id].map((id) => id ? listItems(a, { id }, 'all') : []))).flat();
    if (both.length === 2) conflicts.push({ id: row.id, items: both.map(itemView) });
  }
  const org = await getOrganisation(a), access = ((org?.settings ?? {}) as { memory_approval?: MemoryAccess }).memory_approval ?? 'any_employee';
  const admin = a.role === 'admin';
  const privacy = admin ? { off: await switchedOff(a), rules: (await listRules(a)).filter((x) => x.active).map((x) => ({ id: x.id, rule: x.rule })) } : null;
  // The page shows the newest MEMORY_PAGE items; a search or a filter narrows the rest (a library of thousands is not one page).
  return { admin, filter, conflicts, items: items.slice(0, MEMORY_PAGE).map(itemView), more: Math.max(0, items.length - MEMORY_PAGE), archived, tidyDays: await tidyAfterDays(a), memoryAccess: access, privacy };
}

// A stage move by a person can be taken back for ten minutes: the place it came from is read from the audit trail, never from the form.
async function undoTarget(a: Actor, clientId: string): Promise<string | null> {
  const last = (await a.dal.find<{ at: Date | string; before: { stage?: string | null } | null; after: { by?: string } | null }>('audit_log', { entity: `counterparty:${clientId}`, action: 'client.stage_changed' })).sort((x, y) => +new Date(y.at) - +new Date(x.at))[0];
  return last && last.after?.by === 'person' && last.before?.stage && Date.now() - +new Date(last.at) < 10 * 60_000 ? last.before.stage : null;
}

// "I'm away": who my approvals go to, and until when (an ordinary delegation, so it ends by itself and can be ended early).
async function awayView(a: Actor): Promise<NonNullable<SettingsView['away']>> {
  const now = new Date();
  const people = (await a.dal.find<{ id: string; name: string; status: string }>('profiles')).filter((p) => p.id !== a.profileId && p.status === 'active');
  const live = (await a.dal.find<{ delegate_id: string; expires_at: Date | string; revoked_at: Date | null }>('delegations', { delegator_id: a.profileId })).find((d) => !d.revoked_at && new Date(d.expires_at) > now);
  return { people: people.map((p) => ({ id: p.id, name: p.name })), current: live ? { who: people.find((p) => p.id === live.delegate_id)?.name ?? '', until: live.expires_at } : null };
}

async function settingsView(a: Actor, mfaSecret?: string, choosing?: { id: string; folders: string[] }, picking?: SettingsView['picking']): Promise<SettingsView> {
  const org = await getOrganisation(a);
  const s = (org?.settings ?? {}) as { memory_approval?: MemoryAccess; margin_threshold?: number | null; price_move_threshold?: number | null };
  const roles = new Map((await a.dal.find<{ profile_id: string; role: string }>('memberships')).map((m) => [m.profile_id, m.role]));
  return {
    admin: a.role === 'admin', mfaEnabled: a.mfaEnabled, mfaSecret, warning: await adminWarning(a.dal),
    members: (await a.dal.find<{ id: string; name: string; email: string; status: string }>('profiles')).map((p) => ({ ...p, role: roles.get(p.id) ?? 'employee', me: p.id === a.profileId })),
    memoryAccess: s.memory_approval ?? 'any_employee', margin: s.margin_threshold ?? null, priceMove: s.price_move_threshold ?? null,
    languages: (org?.languages as string[] | undefined) ?? ['en'], dailyLimit: await dailyLimit(a.dal), computerMinutes: await computerLimit(a.dal), utcHours: (await utcOffsetMinutes(a.dal)) / 60, company: a.role === 'admin' ? await getCompany(a) : undefined, fx: a.role === 'admin' ? Object.values(Object.fromEntries((await listFx(a)).map((r) => [`${r.from}${r.to}`, r]))) : [], stages: await stageList(a), paymentsNeedCheck: await paymentsNeedCheck(a), sendingOn: await sendingOn(a),
    connections: await listConnections(a.dal),
    away: await awayView(a),
    paused: await allPaused(a.dal),
    goals: a.role === 'admin' ? (await goalStatuses(a)).map((s) => ({ id: s.goal.id, kind: s.goal.kind, label: goalLabel(s.goal.kind, s.target), ok: s.ok, offenders: s.offenders })) : [],
    flags: await Promise.all(FLAGS.map(async (flag) => ({ flag, enabled: await isEnabled(a.dal, flag) }))), at: new Date(),
    onboarding: await onboardingSteps(a),
    mailboxes: await listMailboxes(a.dal), choosing, workplace: await listWorkplace(a.dal), picking,
    openWeb: (((await getOrganisation(a))?.settings ?? {}) as { open_web?: boolean }).open_web === true,
    sites: (await listSites(a)).map((x) => ({ id: x.id, host: x.host, needs_person: x.needs_person, last_read_at: x.last_read_at, last_error: x.last_error })),
    oauthReady: SIGN_IN_PROVIDERS.filter((p) => process.env[`${p.toUpperCase()}_CLIENT_ID`] && process.env[`${p.toUpperCase()}_CLIENT_SECRET`] && process.env.OAUTH_REDIRECT_BASE_URL),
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
  const thr = p.match(new RegExp(`^/chat/t/(${UUID})(?:/(send|upload|stage|undo|share|unshare|promote|job|note|pay|paycheck|do|doall|no|client|email|prepare|repeat))?$`));
  const jobDone = p.match(new RegExp(`^/chat/t/(${UUID})/job/(${UUID})/done$`));
  const page = async (tab: 'chat' | 'business' | 'memory' | 'settings', n?: Notice, status = 200): Promise<Reply> => ({
    status, html: tab === 'memory' ? memoryPage(c, await memoryView(a, url), n) : tab === 'chat' ? chatPage(c, { ...(await chatView(a, thr?.[1] ?? null, p === '/chat/all', thr?.[2] === 'client')), forms: thr ? await openForms(a, thr[1]) : [], jobs: thr ? await jobsView(a, thr[1]) : [], prefill: url.searchParams.get('say')?.slice(0, 300) }, n) : tab === 'business' ? businessPage(c, await businessView(a, c), await operationsView(a), n) : settingsPage(c, await settingsView(a), n),
  });
  const tab = p.slice(1) as 'chat' | 'business' | 'memory' | 'settings';
  if (!r.post && p === '/operations') return { to: '/business' }; // Operations became part of Business
  if (!r.post && thr && (!thr[2] || thr[2] === 'client')) { try { return await page('chat', notice(r)); } catch (e) { if (e instanceof AccountError) return { to: '/chat' }; throw e; } }
  // The live view of a helper's browser, while a take-over question is open in this chat.
  const tv = p.match(new RegExp(`^/chat/t/(${UUID})/takeover/(${UUID})(?:/(shot|input))?$`));
  if (tv) {
    try {
      if (!r.post && !tv[3]) { const { req } = await viewFor(a, tv[1], tv[2]); return { status: 200, html: takeoverPage(c, { threadId: tv[1], formId: tv[2], title: req.spec.title, intro: req.spec.intro ?? '' }) }; }
      if (!r.post && tv[3] === 'shot') { const s = await viewShot(a, tv[1], tv[2]); return { file: { name: 'view.jpg', bytes: s.jpeg, type: 'image/jpeg', inline: true } }; }
      if (r.post && tv[3] === 'input') { const f = await r.form(); await viewInput(a, tv[1], tv[2], { kind: f.get('kind') as never, x: Number(f.get('x')), y: Number(f.get('y')), text: f.get('text') ?? undefined, key: f.get('key') ?? undefined, dy: Number(f.get('dy')) }); return { status: 204, html: '' }; }
    } catch (e) { if (e instanceof AccountError) return { status: 404, html: '' }; throw e; }
  }
  // A file a helper fetched, opened from its card: only one that belongs to a job run in this chat, always as a download.
  const fileUrl = p.match(new RegExp(`^/chat/t/(${UUID})/file/(${UUID})$`));
  if (!r.post && fileUrl) {
    const runs = (await a.dal.find<{ thread_id: string | null; document_ids: string[] }>('portal_runs')).filter((x) => x.thread_id === fileUrl[1] && (x.document_ids ?? []).includes(fileUrl[2]));
    const [doc] = runs.length ? await a.dal.find<{ filename: string; type: string; file_path: string }>('source_documents', { id: fileUrl[2] }) : [];
    if (!doc) return { to: `/chat/t/${fileUrl[1]}` };
    const types: Record<string, string> = { pdf: 'application/pdf', image: 'application/octet-stream', text: 'text/plain; charset=utf-8' };
    return { file: { name: doc.filename, bytes: await readFile(join(r.storage.root, doc.file_path)), type: types[doc.type] ?? 'application/octet-stream' } };
  }
  const jobUrl = p.match(new RegExp(`^/jobs/(${UUID})(?:/(update))?$`));
  if (jobUrl) {
    try {
      if (r.post && jobUrl[2] === 'update') { await draftStatusUpdate(a, r.deps.writer, jobUrl[1]); return done(`/jobs/${jobUrl[1]}`, 'job.drafted'); }
      if (!r.post) return { status: 200, html: jobPage(c, await jobView(a, jobUrl[1]), notice(r)) };
    } catch (e) { if (e instanceof AccountError) return r.post ? { status: 400, html: jobPage(c, await jobView(a, jobUrl[1]), { error: e.message }) } : { to: '/chat' }; throw e; }
  }
  if (!r.post && p === '/settings/money') return a.role === 'admin' ? { status: 200, html: moneyPage(c, await moneyView(a), url.searchParams.get('ok') === 'money.paid' ? 'money.paid' : undefined) } : { to: '/settings' };
  if (!r.post && p === '/settings/portals') return a.role === 'admin' ? { status: 200, html: portalsPage(c, await portalsView(a), url.searchParams.get('ok') ? { ok: url.searchParams.get('ok')! } : undefined) } : { to: '/settings' };
  // The filing system, kept by the Admin helper: the tree, and two downloads so the business can always take its filing with it.
  // A quote as a document to print or save as a PDF (client-facing numbers only).
  const quoteUrl = p.match(/^\/quote\/([0-9a-f-]{36})$/);
  if (!r.post && quoteUrl) return { status: 200, html: quotePage(c, await quoteDoc(a, quoteUrl[1])) };
  if (!r.post && p === '/filing') return { status: 200, html: filingPage(c, await filingView(a, url.searchParams.get('q') ?? '')) };
  if (!r.post && (p === '/filing/month' || p === '/filing/month.csv')) {
    const m = url.searchParams.get('m') ?? previousMonth();
    if (!MONTH.test(m)) return { to: '/filing' };
    const v = await monthView(a, m);
    return p === '/filing/month' ? { status: 200, html: monthPage(c, v) } : { file: { name: `filing-${m}.csv`, bytes: Buffer.from(filingCsv(v)), type: 'text/csv; charset=utf-8' } };
  }
  if (!r.post && p === '/filing/export.csv') return { file: { name: 'filing-index.csv', bytes: Buffer.from(filingCsv(await filingView(a))), type: 'text/csv; charset=utf-8' } };
  if (!r.post && p === '/filing/export.json') return { file: { name: 'filing.json', bytes: Buffer.from(filingJson(await filingView(a))), type: 'application/json; charset=utf-8' } };
  if (!r.post && p === '/settings/activity') return a.role === 'admin' ? { status: 200, html: activityPage(c, await activity(a)) } : { to: '/settings' };
  if (!r.post && p === '/chat/all') return page('chat', notice(r));
  if (!r.post && p === '/business/memory') return { to: '/memory' };
  if (!r.post && p === '/settings/connect/oauth/callback') {
    try {
      if (url.searchParams.get('error')) throw new AccountError(t(c.lang, 'mail.oauthDenied'));
      await finishConnectOAuth(a, url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '');
      return done('/settings', 'connect.done');
    } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
  }
  if (!r.post && p === '/settings/mailboxes/oauth/callback') {
    try {
      const err = url.searchParams.get('error');
      if (err) throw new AccountError(t(c.lang, 'mail.oauthDenied'));
      await finishMailboxOAuth(a, url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '');
      return done('/settings', 'mail.connected');
    } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
  }
  if (!r.post && p === '/settings/workplace/oauth/callback') {
    try {
      if (url.searchParams.get('error')) throw new AccountError(t(c.lang, 'mail.oauthDenied'));
      await finishWorkplaceOAuth(a, url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '');
      return done('/settings', 'wp.connected');
    } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
  }
  // The Helpers tab (founder, 14 Nov 2026): what each helper is doing and what waits for it. Anyone can look and add a job; admins pause a helper and set its workers.
  if (p === '/helpers' || p.startsWith('/helpers/')) {
    const view = async (n?: Notice, status = 200): Promise<Reply> => ({ status, html: helpersPage(c, await helpersView(a), n) });
    if (!r.post) {
      const ok = url.searchParams.get('ok') ?? '';
      return p === '/helpers' ? view(HELPER_OK.includes(ok) ? { ok: t(c.lang, ok, { n: url.searchParams.get('n') ?? '0' }) } : undefined) : undefined;
    }
    try {
      const back = (key: string, n?: number): Reply => ({ to: `/helpers?ok=${key}${n === undefined ? '' : `&n=${n}`}` });
      if (p === '/helpers/job') { const f = await r.form(); await addHelperJob(a, f.get('agent') ?? '', f.get('goal') ?? '', (f.get('priority') ?? 'normal') as 'normal'); return back('helpers.added'); }
      const jb = p.match(new RegExp(`^/helpers/job/(${UUID})/(first|later|normal|drop)$`));
      if (jb) { if (jb[2] === 'drop') await dropJob(a, jb[1]); else await setPriority(a, jb[1], jb[2]); return back('helpers.updated'); }
      if (p === '/helpers/chase') { const n = await sweepChases(a.dal); return n ? back('chase.done', n) : back('chase.none'); }
      const hl = p.match(/^\/helpers\/loops\/([a-z][a-z0-9_]*)\/(on|off)$/);
      if (hl) { await setLoopOn(a, hl[1], hl[2] === 'on'); return back('helpers.updated'); }
      const hw = p.match(/^\/helpers\/(\w+)\/(workers|pause|resume)$/);
      if (hw) {
        if (!pausable(hw[1])) throw new AccountError('Choose one of the helpers.');
        if (hw[2] === 'workers') await setWorkers(a, hw[1], Number((await r.form()).get('n')));
        else await setAgentPaused(a, hw[1], hw[2] === 'pause');
        return back('helpers.updated');
      }
    } catch (e) { if (e instanceof AccountError) return view({ error: e.message }, 400); throw e; }
    return undefined;
  }
  if (!r.post) return ['chat', 'business', 'memory', 'settings'].includes(tab) ? page(tab, notice(r)) : undefined;
  const homeKey = (['chat', 'business', 'memory', 'operations', 'settings'] as const).find((x) => p.startsWith(`/${x}/`));
  if (!homeKey) return undefined;
  const home = homeKey === 'operations' ? 'business' : homeKey;
  try {
    if (thr && thr[2] && thr[2] !== 'share' && thr[2] !== 'unshare') { const cid = (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: thr[1] }))[0]?.client_id; if (cid) await pickUp(a, cid); } // working on a client makes it yours too
    const sr = p.match(new RegExp(`^/chat/t/(${UUID})/run/(${UUID})/stop$`));
    if (sr) { await requestStop(a, sr[2]); return { to: `/chat/t/${sr[1]}` }; }
    const fm = p.match(new RegExp(`^/chat/t/(${UUID})/form/(${UUID})/(done|no)$`));
    if (fm) {
      if (fm[3] === 'no') await declineForm(a, fm[2]);
      else {
        const f = (r.req.headers['content-type'] ?? '').startsWith('multipart/') ? await upload(r) : await r.form();
        const raw: Record<string, string> = {};
        for (const [k, v] of f.entries()) {
          if (!k.startsWith('f_')) continue;
          if (v instanceof File) {
            if (!v.name || !v.size) continue; // nothing was chosen
            if (v.size > 15 * 1024 * 1024) throw new AccountError('That file is too big (15 MB at most).');
            const up = await uploadDocument(a, r.storage, r.deps.jev, { filename: basename(v.name), bytes: Buffer.from(await v.arrayBuffer()) });
            if (up.documentId) raw[k.slice(2)] = up.documentId;
          } else raw[k.slice(2)] = String(v);
        }
        await answerForm(a, fm[2], raw, f.get('remember') === '1');
      }
      return { to: `/chat/t/${fm[1]}` };
    }
    if (jobDone) { await finishJob(a, jobDone[1], jobDone[2]); return { to: `/chat/t/${jobDone[1]}` }; }
    if (thr?.[2] === 'do' || thr?.[2] === 'no') {
      const f2 = await r.form(), approval = f2.get('approval') ?? '';
      if (thr[2] === 'do') await doIt(a, thr[1], approval, r.deps.sender, f2.get('edited') ? { text: f2.get('edited')!, reason: f2.get('reason') ?? undefined } : undefined); else await notThis(a, thr[1], approval, f2.get('reason') ?? undefined);
      return { to: `/chat/t/${thr[1]}` };
    }
    if (thr?.[2] === 'doall') { await doAll(a, thr[1], (await r.form()).get('approval') ?? '', r.deps.sender); return { to: `/chat/t/${thr[1]}` }; }
    if (thr?.[2] === 'prepare') { await prepareMessage(a, thr[1], (await r.form()).get('kind') === 'reminder' ? 'reminder' : 'confirmation'); return { to: `/chat/t/${thr[1]}` }; }
    if (thr?.[2] === 'email') { await setClientEmail(a, (await thread(a, thr[1])).client_id ?? '', (await r.form()).get('email') ?? ''); return { to: `/chat/t/${thr[1]}/client` }; }
    if (thr?.[2] === 'repeat') { const every = (await r.form()).get('every') ?? ''; if (every === 'stop') await stopRepeat(a, thr[1]); else await setRepeat(a, thr[1], every); return { to: `/chat/t/${thr[1]}` }; }
    if (thr?.[2] === 'job') { await addJob(a, thr[1], (await r.form()).get('title') ?? ''); return { to: `/chat/t/${thr[1]}/client` }; }
    if (thr?.[2] === 'note') { await addNote(a, r.deps.jev, thr[1], (await r.form()).get('text') ?? ''); return done(`/chat/t/${thr[1]}/client`, 'client.noteSaved'); }
    if (thr?.[2] === 'pay') {
      const f = await r.form();
      const amount = (f.get('amount') ?? '').trim();
      await markPayment(a, thr[1], { received: f.get('received') === '1', amount: amount ? Number(amount) : undefined, currency: f.get('currency') ?? undefined, note: f.get('note') ?? undefined });
      return { to: `/chat/t/${thr[1]}/client` };
    }
    if (thr?.[2] === 'paycheck') { const f = await r.form(); await checkPayment(a, thr[1], f.get('payment') ?? '', f.get('ok') === '1'); return { to: `/chat/t/${thr[1]}/client` }; }
    if (thr?.[2] === 'promote') { await promoteNote(a, r.deps.jev, thr[1], (await r.form()).get('note') ?? ''); return done(`/chat/t/${thr[1]}/client`, 'client.noteShared'); }
    if (thr?.[2] === 'stage' || thr?.[2] === 'undo' || thr?.[2] === 'share' || thr?.[2] === 'unshare') {
      const cid = (await thread(a, thr[1])).client_id;
      if (!cid) throw new AccountError(t(c.lang, 'client.notClient'));
      const f = await r.form();
      if (thr[2] === 'stage') await moveClient(a, cid, f.get('stage') ?? '');
      else if (thr[2] === 'undo') { const back = await undoTarget(a, cid); if (!back) throw new AccountError('That move can no longer be undone.'); await moveClient(a, cid, back); }
      else if (thr[2] === 'unshare') await unshareClient(a, cid, f.get('person') ?? '');
      else await shareClient(a, cid, f.get('person') ?? '');
      return done(`/chat/t/${thr[1]}/client`, thr[2] === 'stage' || thr[2] === 'undo' ? 'client.stageSaved' : thr[2] === 'unshare' ? 'client.unshared' : 'client.shared');
    }
    if (p === '/chat/start') { return { to: `/chat/t/${await startSession(a, r.deps, (await r.form()).get('text') ?? '')}` }; }
    if (thr?.[2] === 'send') {
      // The box at the bottom sends text, a file, or both. A plain form post (no file) works too.
      const fd = (r.req.headers['content-type'] ?? '').startsWith('multipart/') ? await upload(r) : await r.form();
      const file = fd.get('file'), picks = fd.getAll('pick').map(String);
      const text = (picks.length ? `${String(fd.get('q') ?? '').trim()}${fd.get('q') ? ' ' : ''}${picks.join(', ')}` : String(fd.get('text') ?? '')).trim().slice(0, 4000); // ticked choices from a helper's question
      const hasFile = file instanceof File && !!file.name;
      if (hasFile) {
        const up = await uploadDocument(a, r.storage, r.deps.jev, { filename: basename(file.name), bytes: Buffer.from(await file.arrayBuffer()) });
        const meeting = up.documentId ? await handleUpload(a, { jev: r.deps.jev, ask: r.deps.ask, writer: r.deps.writer, st: r.storage }, thr[1], { documentId: up.documentId }) : { handled: false };
        void meeting.finished?.catch(() => undefined); // the minutes are written while the person does something else
        if (r.deps.assist && !meeting.handled) void processPending(a, r.storage, r.deps.assist).then(() => proposePricesAll(a.dal)).catch(() => undefined);
      }
      if (text || !hasFile) await send(a, r.deps, text, thr[1]);
      return hasFile ? done(`/chat/t/${thr[1]}`, 'chat.fileReceived') : { to: `/chat/t/${thr[1]}` };
    }
    if (thr?.[2] === 'upload') {
      const file = (await upload(r)).get('file');
      if (!(file instanceof File) || !file.name) throw new AccountError(t(c.lang, 'chat.noFile'));
      const u = await uploadDocument(a, r.storage, r.deps.jev, { filename: basename(file.name), bytes: Buffer.from(await file.arrayBuffer()) });
      // The original is safe already. Reading it (and retrying anything that failed before) happens in the background.
      const meeting = u.documentId ? await handleUpload(a, { jev: r.deps.jev, ask: r.deps.ask, writer: r.deps.writer, st: r.storage }, thr[1], { documentId: u.documentId }) : { handled: false };
      void meeting.finished?.catch(() => undefined);
      if (r.deps.assist && !meeting.handled) void processPending(a, r.storage, r.deps.assist).then(() => proposePricesAll(a.dal)).catch(() => undefined);
      return page('chat', { ok: t(c.lang, u.duplicate ? 'chat.uploadedAgain' : 'chat.received', { name: file.name }) }); // the same words whatever the privacy check decided
    }
    if (p === '/memory/privacy/categories') {
      await requireAdmin(a);
      const on = (await r.form()).getAll('on');
      await setCategories(a, Object.keys(SWITCHABLE).filter((k) => !on.includes(k)));
      await rescan(a, r.deps.jev);
      return done('/memory', 'priv.saved');
    }
    if (p === '/memory/privacy/rules') { await addRule(a, (await r.form()).get('rule') ?? ''); await rescan(a, r.deps.jev); return done('/memory', 'priv.ruleAdded'); }
    const rm = p.match(new RegExp(`^/memory/privacy/rules/(${UUID})/remove$`));
    if (rm) { await removeRule(a, rm[1]); return done('/memory', 'priv.ruleRemoved'); }
    if (p === '/business/setup') {
      let said = ((await r.form()).get('prompt') ?? '').trim();
      if (!said) { const d = await buildDigest(a.dal); said = d.messages ? `This is what comes in:\n${digestText(d)}` : 'Set up from my work mail.'; } // nobody has to type it
      await firstRun(a, said);
      return done('/business', 'diagram.made');
    }
    const lp = p.match(/^\/business\/loops\/([a-z][a-z0-9_]*)\/(on|off)$/);
    if (lp) { await setLoopOn(a, lp[1], lp[2] === 'on'); return done('/business', lp[2] === 'on' ? 'loops.nowOn' : 'loops.nowOff'); }
    let m = p.match(/^\/business\/agents\/(\w+)\/(pause|resume)$/);
    if (m) {
      const key = m[1];
      if (!pausable(key)) throw new AccountError('unknown agent');
      await setAgentPaused(a, key, m[2] === 'pause');
      return done('/business', m[2] === 'pause' ? 'agents.nowPaused' : 'agents.nowOn', key);
    }
    if (p === '/memory/tidy') {
      await requireAdmin(a);
      const raw = ((await r.form()).get('days') ?? '').trim();
      try {
        await setTidyAfterDays(a, raw ? Number(raw) : null);
        await proposeTidyUp(a);
      } catch (e) { if (e instanceof AccountError) return page('memory', { error: e.message }, 400); throw e; }
      return done('/memory', 'mem.tidied');
    }
    m = p.match(new RegExp(`^/memory/(${UUID})/(verify|correct|archive|restore)$`));
    if (m) {
      try {
        if (m[2] === 'restore') { await restoreItem(a, id(m)); return done('/memory', 'mem.restored'); }
        if (m[2] === 'archive') {
          const [doc] = await listItems(a, { id: id(m), type: 'document' });
          if (!doc?.document_id) throw new AccountError('Only a document can be archived here.');
          await archiveDocument(a, doc.document_id);
          return done('/memory', 'mem.archived');
        }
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
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/(automatic|ask)$`));
    if (m) { await requestModeChange(a, id(m), m[2] === 'automatic' ? 'exception_only' : 'approval'); return done('/business', 'trust.asked'); } // an approval item: nothing changes until an admin says yes
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/rollback$`));
    if (m) { await rollback(a, id(m)); return done('/business', 'wf.rolledBack'); }
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/(real|practice)$`));
    if (m) { await setDryRun(a, id(m), m[2] === 'practice'); return done('/business', m[2] === 'real' ? 'wf.nowReal' : 'wf.nowPractice'); }
    m = p.match(new RegExp(`^/business/workflows/(${UUID})/activate$`));
    if (m) {
      const version = (await r.form()).get('version') ?? '';
      if (!(await a.dal.find('workflow_versions', { id: version, workflow_id: id(m) })).length) throw new AccountError('no such version');
      await approve(a, await requestWorkflowActivation(a, version)); // the admin's one tap is the approval; both steps are audited
      return done('/business', 'wf.turnedOn');
    }
    if (p === '/settings/mfa/start') return { status: 200, html: settingsPage(c, await settingsView(a, await startMfa(a))) };
    if (p === '/settings/mfa/confirm') { await confirmMfa(a, ((await r.form()).get('code') ?? '').trim()); return done('/settings', 'mfa.enabled'); }
    if (p === '/settings/offer/accept') { await acceptRoleOffer(a); return { to: '/inbox?ok=members.offerAccepted' }; }
    if (p === '/settings/stages') { await setStages(a, ((await r.form()).get('stages') ?? '').split(/\r?\n/)); return done('/settings', 'settings.saved'); }
    if (p === '/settings/sending') { await setSending(a, (await r.form()).get('on') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/away') {
      const f = await r.form(), until = new Date(`${f.get('until') ?? ''}T23:59:59`);
      if (Number.isNaN(until.getTime())) throw new AccountError('Pick the day you are back.');
      await delegate(a, f.get('to') ?? '', until);
      return done('/settings', 'away.set');
    }
    if (p === '/settings/away/end') { for (const d of await a.dal.find<{ id: string; revoked_at: Date | null }>('delegations', { delegator_id: a.profileId })) if (!d.revoked_at) await revokeDelegation(a, d.id); return done('/settings', 'away.ended'); }
    if (p === '/settings/import') {
      const f = await r.form(), kind = f.get('kind') === 'prices' ? 'prices' : 'clients';
      await importPasted(a, r.storage, kind, f.get('text') ?? '');
      return done('/inbox', 'import.ready');
    }
    if (p === '/settings/pause/on' || p === '/settings/pause/off') { await setAllPaused(a, p.endsWith('/on')); return done('/settings', p.endsWith('/on') ? 'pause.nowOn' : 'pause.nowOff'); }
    if (p === '/settings/computer/switch') { await setComputerOn(a, (await r.form()).get('on') === '1'); return { to: '/settings/portals' }; }
    if (p === '/settings/portals/switch') { await setPortalsOn(a, (await r.form()).get('on') === '1'); return { to: '/settings/portals' }; }
    if (p === '/settings/portals/add') {
      const f = await r.form();
      await addPortal(a, { name: f.get('name') ?? '', url: f.get('url') ?? '', username: f.get('username') ?? '', password: f.get('password') ?? '', extraOrigins: (f.get('extra') ?? '').split(/\s+/).filter(Boolean), understood: f.get('understood') === '1' });
      return { to: '/settings/portals?ok=portals.added' };
    }
    const ps = p.match(new RegExp(`^/settings/portals/(${UUID})/(paused|approved|retired)$`));
    if (ps) { await setPortalStatus(a, ps[1], ps[2] as 'paused' | 'approved' | 'retired'); return { to: '/settings/portals' }; }
    const pr = p.match(new RegExp(`^/settings/portals/recipe/(${UUID})/(approve|retire)$`));
    if (pr) { await decideRecipe(a, pr[1], pr[2] as 'approve' | 'retire'); return { to: '/settings/portals' }; }
    const mp = p.match(new RegExp(`^/settings/money/paid/(${UUID})$`));
    if (mp) { await markSupplierPaid(a, mp[1]); return { to: '/settings/money?ok=money.paid' }; }
    if (p === '/settings/goals/add') { const f = await r.form(); await addGoal(a, f.get('kind') ?? '', Number(f.get('n'))); return done('/settings', 'goals.added'); }
    const gr = p.match(new RegExp(`^/settings/goals/(${UUID})/remove$`));
    if (gr) { await removeGoal(a, gr[1]); return done('/settings', 'goals.removed'); }
    if (p === '/settings/payments') { await setPaymentsNeedCheck(a, (await r.form()).get('on') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/company') { const f = await r.form(); await setCompany(a, { name: f.get('name') ?? '', details: f.get('details') ?? '', terms: f.get('terms') ?? '' }); return done('/settings', 'settings.saved'); }
    if (p === '/settings/fx') { const f = await r.form(); await setFxRate(a, { from: f.get('from') ?? '', to: f.get('to') ?? '', rate: Number(f.get('rate')) }); return done('/settings', 'settings.saved'); }
    if (p === '/settings/computer-limit') { await setComputerLimit(a, Number((await r.form()).get('minutes'))); return done('/settings', 'settings.saved'); }
    if (p === '/settings/timezone') { await setUtcOffset(a, Number((await r.form()).get('hours'))); return done('/settings', 'settings.saved'); }
    if (p === '/settings/limit') { await setDailyLimit(a, Number((await r.form()).get('limit'))); return done('/settings', 'settings.saved'); }
    if (p === '/settings/openweb') { await setOpenWeb(a, (await r.form()).get('on') === 'yes'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/sites/add') { await addSite(a, (await r.form()).get('host') ?? ''); return done('/settings', 'sites.added'); }
    const rs = p.match(new RegExp(`^/settings/sites/(${UUID})/remove$`));
    if (rs) { await removeSite(a, rs[1]); return done('/settings', 'sites.removed'); }
    if (p === '/settings/invite') {
      const f = await r.form(), email = (f.get('email') ?? '').trim(), role = f.get('role');
      if (role !== 'admin' && role !== 'employee') throw new AccountError('Choose a role.');
      const token = await invite(a, email, role), base = (process.env.OAUTH_REDIRECT_BASE_URL ?? `http://${r.req.headers.host ?? 'localhost'}`).replace(/\/$/, '');
      const link = `${base}/join?code=${encodeURIComponent(token)}`;
      let emailed = false;
      if (r.deps.sender) { // the admin named this person; if a mail server is set, the link is sent as well as shown
        try { await r.deps.sender.send({ to: email, subject: 'You are invited to join your team', text: `You have been invited to join your team.\nOpen this link to choose a password. It works once and expires in 72 hours:\n${link}` }); emailed = true; await appendAudit(a.dal, { actor: a.profileId, action: 'invitation.emailed', entity: `profile:${a.profileId}`, after: { to_domain: email.split('@')[1] ?? '' } }); }
        catch { /* the link is still shown below */ }
      }
      return { status: 200, html: inviteDonePage(c, email, link, emailed) };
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
    if (p === '/settings/connect/oauth/start') {
      try {
        const f = await r.form(), provider = f.get('provider') ?? '';
        if (!isOAuthProvider(provider) || !SIGN_IN_PROVIDERS.includes(provider)) throw new AccountError(t(c.lang, 'mail.noOauth'));
        return { to: await startConnectOAuth(a, provider, (f.get('username') ?? '').trim()) };
      } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
    }
    if (p.startsWith('/settings/mailboxes/')) {
      try {
        const mail = (): MailDeps => {
          if (!r.deps.assist) throw new AccountError(t(c.lang, 'mail.noAssist'));
          return { st: r.storage, assist: r.deps.assist, router: pendingRouter, jev: r.deps.jev, drafter: r.deps.drafter, writer: r.deps.writer, quoter: r.deps.quoter };
        };
        if (p === '/settings/mailboxes/connect') {
          const f = await r.form();
          await connectMailbox(a, { host: f.get('host') ?? '', port: Number(f.get('port') || 993), username: (f.get('username') ?? '').trim(), password: f.get('password') ?? '' });
          return done('/settings', 'mail.connected');
        }
        if (p === '/settings/mailboxes/oauth/start') {
          const f = await r.form(), provider = f.get('provider') ?? '';
          if (!isOAuthProvider(provider) || !SIGN_IN_PROVIDERS.includes(provider)) throw new AccountError(t(c.lang, 'mail.noOauth'));
          return { to: await startOAuth(a, provider, (f.get('username') ?? '').trim()) };
        }
        m = p.match(new RegExp(`^/settings/mailboxes/(${UUID})/(folders/load|folders/save|pull|older|testmail)$`));
        if (m?.[2] === 'folders/load') return { status: 200, html: settingsPage(c, await settingsView(a, undefined, { id: id(m), folders: await availableFolders(a, id(m), mail()) })) };
        if (m?.[2] === 'folders/save') { const f = await r.form(); await setFolders(a, id(m), f.getAll('folder')); await setSentFolders(a, id(m), f.getAll('sent')); return done('/settings', 'mail.foldersSaved'); }
        if (m?.[2] === 'older') {
          const res = await pullOlder(a, id(m), (await r.form()).get('q') ?? '', mail());
          return page('settings', { ok: t(c.lang, 'mail.olderDone', { found: String(res.found), n: String(res.imported) }) });
        }
        if (m?.[2] === 'testmail') { const n = await addTestMail(a, id(m), mail()); return page('settings', { ok: t(c.lang, 'mail.testAdded', { n: String(n) }) }); }
        if (m?.[2] === 'pull') {
          await requireAdmin(a);
          const res = await pullMailbox(a.dal, id(m), mail());
          return page('settings', res.error ? { error: t(c.lang, 'mail.pullProblem', { error: res.error }) } : { ok: t(c.lang, 'mail.pulled', { n: String(res.imported) }) });
        }
      } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
    }
    if (p.startsWith('/settings/workplace/')) {
      try {
        const files = (): FilesDeps => {
          if (!r.deps.assist) throw new AccountError(t(c.lang, 'mail.noAssist'));
          return { st: r.storage, assist: r.deps.assist, router: pendingRouter, jev: r.deps.jev };
        };
        if (p === '/settings/workplace/oauth/start') {
          const f = await r.form(), provider = f.get('provider') ?? '';
          if (!isOAuthProvider(provider) || !SIGN_IN_PROVIDERS.includes(provider)) throw new AccountError(t(c.lang, 'mail.noOauth'));
          return { to: await startWorkplaceOAuth(a, provider, (f.get('username') ?? '').trim(), f.get('write') === '1') };
        }
        m = p.match(new RegExp(`^/settings/workplace/(${UUID})/(choose|picks|add|sync)$`));
        if (m?.[2] === 'choose') { const got = await browse(a, id(m), {}); return { status: 200, html: settingsPage(c, await settingsView(a, undefined, undefined, { id: id(m), files: got.files.map((f) => ({ id: f.id, name: f.name, folder: f.folder })), calendars: got.calendars, suggested: got.suggested })) }; }
        if (m?.[2] === 'picks') {
          type P = { id: string; name: string; kind: 'file' | 'folder' };
          const f = await r.form(), parse = (k: string) => f.getAll(k).map((x): P | null => { try { return JSON.parse(x) as P; } catch { return null; } }).filter((x): x is P => !!x?.id);
          await setPicks(a, id(m), { files: parse('file'), calendars: parse('calendar') });
          return done('/settings', 'wp.picksSaved');
        }
        if (m?.[2] === 'add') { await pickById(a, id(m), {}, (await r.form()).get('link') ?? ''); return done('/settings', 'wp.picksSaved'); }
        if (m?.[2] === 'sync') {
          await requireAdmin(a);
          const res = await syncAccount(a.dal, id(m), files());
          return page('settings', res.error ? { error: t(c.lang, 'wp.syncProblem', { error: res.error }) } : { ok: [t(c.lang, 'wp.synced', { files: String(res.files), unchanged: String(res.unchanged), events: String(res.events) }), res.skipped.length ? t(c.lang, 'wp.syncSkipped', { skipped: res.skipped.join('; ') }) : ''].filter(Boolean).join(' ') });
        }
      } catch (e) { if (e instanceof AccountError) return page('settings', { error: e.message }, 400); throw e; }
    }
    if (p === '/settings/approval') { await setMemoryApprovalAccess(a, (await r.form()).get('access') as MemoryAccess); return done('/memory', 'settings.saved'); }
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

export interface MemoryCard { id: string; kind: string; change: string; before: string; after: string; source: string | null; needsTier: boolean; keepIds: [string, string] | null; routine: boolean }
type Row = { id: string; kind: string; memory_item_id: string | null; other_item_id: string | null; detail: { change?: string; before?: unknown; after?: unknown; source?: string; risk_tier?: string | null } };

// The same rules as the service functions: an employee sees these only if an admin allows it, only for items they may see,
// and never for an item they added themselves. Acting is still checked again by the service function.
export async function memoryInbox(a: Actor): Promise<MemoryCard[]> {
  const rows = await a.dal.find<Row>('inbox_items', { status: 'open' });
  const access = (((await getOrganisation(a))?.settings ?? {}) as { memory_approval?: MemoryAccess }).memory_approval;
  const out: MemoryCard[] = [];
  for (const r of rows) {
    if (!r.memory_item_id) continue; // the Session 13C cards are drawn by workInbox
    const [item] = await listItems(a, { id: r.memory_item_id }, 'all');
    if (!item || (r.kind === 'tidy_up' && a.role !== 'admin') || (a.role !== 'admin' && (access === 'admin_only' || (r.kind !== 'affected_by_correction' && item.author === a.profileId)))) continue;
    const d = r.detail;
    out.push({
      id: r.id, kind: r.kind, change: d.change ?? '', before: fmt(d.before), after: fmt(d.after), source: d.source ? sourceLink(d.source) : null,
      routine: r.kind === 'memory_approval' && item.risk_tier === 'general', needsTier: r.kind === 'memory_approval' && !item.risk_tier, keepIds: r.kind === 'conflict' && r.other_item_id ? [r.memory_item_id, r.other_item_id] : null,
    });
  }
  return out;
}

// One tap on a Session 13C card. The kind of card decides what the answer means.
export async function workAct(a: Actor, id: string, answer: string, f: URLSearchParams = new URLSearchParams()): Promise<void> {
  const [row] = await a.dal.find<{ kind: string }>('inbox_items', { id });
  if (row?.kind === 'step_question') await answerStep(a, id, answer, f.getAll('change'));
  else if (row?.kind === 'shadow_difference') await answerShadow(a, id, answer);
  else if (row?.kind === 'done_by_hand') await answerByHand(a, id, answer);
  else throw new AccountError('unknown action');
}

export const tidyAllAct = (a: Actor, action: 'archive' | 'keep') => tidyAll(a, action);
export const approveRoutineAct = (a: Actor) => approveAllGeneral(a);
export const approveSelectedAct = (a: Actor, ids: string[]) => approveSelected(a, ids);

// One tap on a task (Session 13D). "done" takes a note and/or a file; "override" is the admin's skip or finish-without-proof, with a reason.
export async function taskAct(a: Actor, st: Storage, req: IncomingMessage, id: string, verb: string, form: () => Promise<URLSearchParams>): Promise<void> {
  if (verb === 'done') {
    const fd = await new Request('http://x/', { method: 'POST', headers: { 'content-type': req.headers['content-type'] ?? '' }, body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } as RequestInit).formData();
    const file = fd.get('file');
    await completeTask(a, st, id, { text: String(fd.get('note') ?? ''), file: file instanceof File && file.name ? { filename: basename(file.name), bytes: Buffer.from(await file.arrayBuffer()) } : undefined });
  } else if (verb === 'candidate') await answerCandidate(a, id, (await form()).get('answer') === 'yes');
  else { const f = await form(); await overrideTask(a, id, f.get('reason') ?? '', f.get('how') === 'skipped' ? 'skipped' : 'done'); }
}

export async function memoryAct(a: Actor, id: string, verb: string, f: URLSearchParams): Promise<void> {
  const tier = (f.get('tier') || undefined) as Tier | undefined;
  if (verb === 'approve') await approveItem(a, id, tier);
  else if (verb === 'reject') await rejectItem(a, id, f.get('note')?.trim() || undefined);
  else if (verb === 'keep') await resolveConflict(a, id, f.get('keep') ?? '', tier);
  else if (verb === 'archive' || verb === 'keepit') await tidyDecide(a, id, verb === 'archive' ? 'archive' : 'keep');
  else if (verb === 'affected') {
    const action = f.get('action');
    if (action !== 'requote' && action !== 'resend' && action !== 'no_action') throw new AccountError('Choose what should happen.');
    await resolveAffected(a, id, action);
  } else throw new AccountError('unknown action');
}
