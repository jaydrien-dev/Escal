import { proposePricesAll } from '../extraction/priceproposal.ts';
import { handleUpload } from '../chat/meetings.ts';
import { contextUsage } from '../agents/context.ts';
import type { IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { appendAudit } from '../audit/audit.ts';
import { mayRunAutomatically } from '../config/usage.ts';
import { onboardingSteps } from '../accounts/onboarding.ts';
import { orgMembers, acceptRoleOffer, adminWarning, AccountError, changePassword, changeRole, confirmMfa, invite, logoutEverywhere, reinstate, updateProfile, requireAdmin, startMfa, suspend, type Actor, type Role } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { AGENT_NAME, AGENTS, allPaused, pausedAgents, setAgentPaused, setAllPaused, type Pausable } from '../agents/core.ts';
import { loopStates, setLoopOn } from '../agents/loops.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import { recentTasks, startFromChat, startTask } from '../agents/team.ts';
import { surpriseGoal } from '../strategy/surprise.ts';
import { sttEnabled } from '../chat/transcribe.ts';
import { clientJobs, draftStatusUpdate, getJob, jobLinks, jobTimes, moveClient, whatBlocksClosing } from '../chat/jobs.ts';
import { homeHints } from './suggest.ts';
import { applySeed, makeSeed } from '../seed/seed.ts';
import { LOST, broughtInBy, getClient, peopleWithAccess, pickUp, setClientEmail, setStages, shareClient, stageList, unshareClient } from '../chat/clients.ts';
import { draftText, addJob, addNote, bulkWaiting, prepareMessage, doAll, doIt, sendingOn, setSending, finishJob, listJobs, listNotes, listPayments, markPayment, checkPayment, notThis, paymentsNeedCheck, promoteNote, setPaymentsNeedCheck, waitingApprovals, markSupplierPaid } from '../chat/session.ts';
import { deleteSession, messages, newThread, send, sessions, startSession, teamThread, thread, type ChatDeps } from '../chat/chat.ts';
import { teamData, TEAM } from './clients.ts';
import { areaHead, areaPage, type Area } from './areas.ts';
import { activeRepeat, setRepeat, stopRepeat } from '../chat/repeat.ts';
import { FLAGS, isEnabled, setFlag } from '../config/flags.ts';
import { allowance, allowRoutine, autopilotList, autopilotOn, setAllowance, setAutopilot, setKindRevoked } from '../chat/autopilot.ts';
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
import { activity, activityPage } from './activity.ts';
import { fileNew, filingCsv, filingJson, filingView, MONTH, monthView, previousMonth } from '../agents/filing.ts';
import { describe, interpret, lookup, SOURCES, type Query, type Source } from '../memory/lookup.ts';
import { bizView, myBusinessPage } from './mybusiness.ts';
import { setStep, type StepStatus } from '../compliance/errands.ts';
import { beginBusiness, ensureBizThread, ideaChosen, startRunning, switchToSurprise } from '../plan/plan.ts';
import { removeStripeKey, removeWebhookSecret, saveStripeKey, saveWebhookSecret, syncStripe } from '../accounting/stripe.ts';
import { artifactFile, getArtifact, listArtifacts } from '../artifacts/artifacts.ts';
import { connectorStatuses } from '../integrations/status.ts';
import { artifactPage, artifactsPage, artifactView } from './artifacts-page.ts';
import { listFx, setFxRate } from '../agents/fx.ts';
import { getCompany, setCompany } from '../chat/company.ts';
import { quoteDoc, quotePage } from './quote.ts';
import { monthPage } from './filing.ts';
import { moneyPage, moneyView } from './money.ts';
import { portalsPage, portalsView } from './portals.ts';
import { answerForm, declineForm, openForms } from '../chat/forms.ts';
import { requestStop } from '../portals/runner.ts';
import { endBriefings, GRANTABLE } from '../chat/briefing.ts';
import { answerRoom, closeRoom, endRoom, hasRoom, openRoom, roomOf } from '../chat/briefroom.ts';
import { stopThread } from '../chat/stop.ts';
import { currentRun, drive, frameOf, handBack, screensFor, streamOf, takeOver } from '../portals/screens.ts';
import { screenPage } from './screenview.ts';
import { usageToday } from '../config/usage.ts';
import { workingIn } from '../agents/history.ts';
import { searchAll, searchPage } from './search.ts';
import { jobsView } from './jobcards.ts';
import { setComputerOn } from '../portals/computer.ts';
import { addPortal, decideRecipe, setPortalStatus, setPortalsOn } from '../portals/portals.ts';
import { addObjective, closeObjective, objectivesView, recordResult } from '../agents/objectives.ts';
import { addGoal, goalLabel, goalStatuses, removeGoal } from '../chat/goals.ts';
import { importPasted } from '../ingestion/csvimport.ts';
import { delegate, revokeDelegation } from '../approvals/approvals.ts';
import { billFor } from '../config/billing.ts';
import { handOver } from '../accounts/handover.ts';
import { restoreAll } from '../tenancy/export.ts';
import { flowOf } from './flow.ts';
import { chosenModel, modelChoices, setModelChoice } from '../config/models.ts';
import { alertEmail, computerLimit, dailyLimit, moneyLimit, setMoneyLimit, spendToday, setAlertEmail, setComputerLimit, setDailyLimit, setSpendCaps, spendCaps, setUtcOffset, utcOffsetMinutes } from '../config/usage.ts';
import { t } from './i18n.ts';
import { esc, page as shellPage, type Ctx } from './pages.ts';
import { setSiteAllow } from '../portals/allow.ts';
import { hasConnectorKey, computerOf, listLocalJobs, newConnectorKey, sendLocalJob } from '../connector/hub.ts';
import { businessPage, chatPage, deletePage, inviteDonePage, memoryPage, orgSettingsPage, userSettingsPage, jobPage, type BusinessView, type ChatView, type JobView, type MemoryView, type ItemView, type Notice, type SettingsView } from './tab-pages.ts';

// Routes and data for Chat, Business and Settings. Every change goes through the existing service functions,
// which check the role, enforce the rules and write the audit log; nothing here writes to the database directly.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MAX_UPLOAD = 10_000_000;
export interface Route { a: Actor; c: Ctx; url: URL; post: boolean; req: IncomingMessage; form: () => Promise<URLSearchParams>; deps: ChatDeps; storage: Storage }
export type Reply = { status: number; html: string } | { to: string } | { stream: { body: ReadableStream<Uint8Array>; type: string; abort: () => void } } | { file: { name: string; bytes: Buffer; type: string; inline?: boolean } };

const USER_PATH = /^\/settings\/(profile|password|signout-all|mfa|away)(\/|$)/;
const OK_KEYS = ['profile.saved', 'goals.added', 'goals.removed', 'pause.nowOn', 'pause.nowOff', 'import.ready', 'trust.asked', 'away.set', 'away.ended', 'loops.nowOn', 'loops.nowOff', 'wf.turnedOn', 'wf.nowReal', 'wf.nowPractice', 'sites.added', 'sites.removed', 'chat.fileReceived', 'priv.saved', 'priv.ruleAdded', 'priv.ruleRemoved', 'diagram.made', 'settings.saved', 'wf.asked', 'wf.rolledBack', 'members.roleChanged', 'members.roleOffered', 'members.suspended', 'members.reinstated', 'members.offerAccepted', 'mfa.enabled', 'agents.nowPaused', 'agents.nowOn', 'conn.revoked', 'mail.connected', 'wp.connected', 'connect.done', 'wp.picksSaved', 'mail.foldersSaved', 'ops.asked', 'mem.verified', 'mem.corrected', 'mem.correctionAsked', 'mem.archived', 'mem.restored', 'mem.tidied', 'desk.sent'];
const pausable = (k: string): k is Pausable => (AGENTS as readonly string[]).includes(k);
const agentKey = (k: string) => k;
// A saved setting comes back to where it lives (17 Nov 2026): personal ones to User settings, member changes to the Organisation page, the rest to Organisation settings.
const USER_SETTING = /^(mfa\.|away\.|profile\.|password\.)/;
const done = (path: string, key: string, agent?: string): Reply => ({ to: `${path === '/settings' ? (USER_SETTING.test(key) ? '/settings' : /^members\./.test(key) ? '/organisation' : '/organisation/settings') : path}?ok=${key}${agent ? `&agent=${agent}` : ''}` });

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
    const usage = a.role === 'admin' ? await usageToday(a.dal) : null;
    return { roomOpen: th.client_id ? (await roomOf(a, threadId)).open : false, briefed: !!th.client_id || await hasRoom(a, threadId), home: { noBox: false, sending: await sendingOn(a), usage: usage ? { calls: usage.calls, limit: usage.limit } : null, hints: await homeHints(a, stages) }, mode: detail ? 'client' : 'session', voice: sttEnabled(), sessions: list, hasMore: false, current: { id: threadId, title: th.title, client, context: await contextUsage(a, threadId), sends: th.client_id ? (await sendingOn(a)) && !!(await a.dal.find<{ email: string | null }>('counterparties', { id: th.client_id }))[0]?.email : null },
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

async function businessView(a: Actor): Promise<BusinessView> {
  const paused = await pausedAgents(a);
  const byLabel = new Map(AGENTS.map((g) => [AGENT_NAME[g].replace(/ agent$/, ''), g]));
  const nodes = (await workspace(a)).nodes.map((n) => {
    const g = n.kind === 'department' ? byLabel.get(n.label) : undefined;
    return { id: n.id, label: n.label, kind: n.kind, status: g && paused.includes(g) ? 'paused' : n.status, unverified: n.label_tag !== null, evidence: n.evidence.length, links: n.links };
  });
  return { admin: a.role === 'admin', nodes, agents: [...AGENTS].map((k) => ({ key: agentKey(k), paused: paused.includes(k) })), team: a.role === 'admin' ? await recentTasks(a.dal) : [], loops: await loopStates(a) };
}

// Business > Memory: every current item the person may see, narrowed by what they typed. Search is plain matching on the key, field and value.
const MEMORY_PAGE = 200;
async function memoryView(a: Actor, url: URL, ask?: (prompt: string) => Promise<string>): Promise<MemoryView> {
  const get = (k: string) => url.searchParams.get(k) ?? '';
  // After a change the person lands where they made it: a privacy change on Privacy, any other change (or a list filter) on Browse.
  const view = (['search', 'browse', 'privacy'] as const).find((x) => x === get('view')) ?? (get('ok').startsWith('priv.') ? 'privacy' : ['ok', 'show', 'type', 'trust', 'tier'].some((k) => get(k)) ? 'browse' : 'search');
  const filter = { q: get('q').trim().slice(0, 200), type: get('type'), trust: get('trust'), tier: get('tier') };
  // The search view: plain matching, or (if asked, and a model is set up) a question in plain words turned into a filter that is shown back. The AI never writes the answer.
  const kinds = get('kinds').split(',').filter((k): k is Source => (SOURCES as readonly string[]).includes(k)), plain = get('plain') === '1' && !!filter.q;
  // The model call is counted like any other automatic work and stops at the daily limit (then it is plain keyword search).
  const asked = plain && ask && await mayRunAutomatically(a.dal) ? await interpret(ask, filter.q) : null;
  if (plain && ask && asked !== null) await appendAudit(a.dal, { actor: a.profileId, action: 'memory.interpreted', entity: 'memory:search', after: { calls: 1 } });
  const query: Query = asked ?? { text: filter.q, ...(kinds.length && { kinds }) };
  if (asked && kinds.length) query.kinds = kinds;
  const answer = view === 'search' ? await lookup(a, query) : { query, blocks: [], hits: [], empty: true };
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
  return { admin, filter, conflicts, items: items.slice(0, MEMORY_PAGE).map(itemView), more: Math.max(0, items.length - MEMORY_PAGE), archived, tidyDays: await tidyAfterDays(a), memoryAccess: access, privacy,
    view, q: filter.q, plain, kinds, understood: asked ? describe(asked) : '', answer, filing: await filingView(a, view === 'browse' ? filter.q : '') };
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
    languages: (org?.languages as string[] | undefined) ?? ['en'], dailyLimit: await dailyLimit(a.dal), computer: a.role === 'admin' ? { key: await hasConnectorKey(a.dal), on: computerOf(a.dal.tenantId), jobs: (await listLocalJobs(a.dal, 5)).map((j) => ({ id: j.id, what: j.kind === 'agent' ? `${j.agent}` : 'list', folder: j.folder, status: j.status, summary: j.summary, change: j.change })) } : undefined, models: a.role === 'admin' ? { names: Object.keys(modelChoices()), current: await chosenModel(a) } : undefined, money: a.role === 'admin' ? { limit: await moneyLimit(a.dal), spent: await spendToday(a.dal) } : undefined, spendCaps: a.role === 'admin' ? await spendCaps(a.dal) : undefined, computerMinutes: await computerLimit(a.dal), alertEmail: a.role === 'admin' ? (await alertEmail(a.dal)) ?? '' : undefined, utcHours: (await utcOffsetMinutes(a.dal)) / 60, company: a.role === 'admin' ? await getCompany(a) : undefined, fx: a.role === 'admin' ? Object.values(Object.fromEntries((await listFx(a)).map((r) => [`${r.from}${r.to}`, r]))) : [], stages: await stageList(a), paymentsNeedCheck: await paymentsNeedCheck(a), sendingOn: await sendingOn(a), autopilotOn: await autopilotOn(a.dal), allowance: await allowance(a.dal), bill: a.role === 'admin' ? await billFor(a.dal, new Date().toISOString().slice(0, 7)) : undefined, otherAdmins: a.role === 'admin' ? (await orgMembers(a)).filter((m) => m.role === 'admin' && m.status === 'active' && !m.me).map((m) => ({ id: m.id, name: m.name })) : [], autopilotKinds: await autopilotList(a.dal), connectors: await connectorStatuses(a.dal),
    connections: await listConnections(a.dal),
    away: await awayView(a),
    profile: await (async () => { const [p] = await a.dal.find<{ name: string; email: string; phone: string | null }>('profiles', { id: a.profileId }); return p ? { name: p.name, email: p.email, phone: p.phone } : undefined; })(),
    paused: await allPaused(a.dal),
    objectives: a.role === 'admin' ? await objectivesView(a.dal) : [],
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
  const thr = p.match(new RegExp(`^/chat/t/(${UUID})(?:/(send|upload|stage|undo|share|unshare|promote|job|note|pay|paycheck|do|doall|no|client|email|prepare|repeat|endbrief|delete|talk|flow))?$`));
  const jobDone = p.match(new RegExp(`^/chat/t/(${UUID})/job/(${UUID})/done$`));
  const teamId = !r.post && p === '/chat' && !c.locked ? await teamThread(a) : null; // Clients itself shows the team's own chat
  const page = async (tab: 'chat' | 'business' | 'memory' | 'settings', n?: Notice, status = 200): Promise<Reply> => ({
    status, html: tab === 'memory' ? memoryPage(c, await memoryView(a, url, r.deps.ask), n) : tab === 'chat' ? chatPage(c, { ...(await chatView(a, thr?.[1] ?? teamId, p === '/chat/all', thr?.[2] === 'client')), forms: thr ? await openForms(a, thr[1]) : [], jobs: thr ? await jobsView(a, thr[1]) : [], team: (thr?.[1] ?? teamId) && thr?.[2] !== 'client' ? await teamData(a, c, (thr?.[1] ?? teamId)!) : undefined, prefill: url.searchParams.get('say')?.slice(0, 300) }, n) : tab === 'business' ? businessPage(c, await businessView(a), n) : USER_PATH.test(p) || p === '/settings' ? userSettingsPage(c, await settingsView(a), url.searchParams.get('q') ?? '', n) : orgSettingsPage(c, await settingsView(a), url.searchParams.get('q') ?? '', n),
  });
  const tab = p.slice(1) as 'chat' | 'business' | 'memory' | 'settings';
  const area = !r.post ? /^\/(marketing|money|admin)$/.exec(p)?.[1] as Area | undefined : undefined;
  if (c.locked && !r.post && (p === '/chat' || p.startsWith('/chat/') || area)) return { to: '/mybusiness' }; // Clients, Marketing, Money and Admin stay shut until the business page is filled in
  if (area) {
    // Marketing, Money and Admin (founder, 24 Nov 2026): the helpers' cards and log on top, then what the area produces.
    const voice = !!process.env.STT_API_KEY?.trim();
    if (area !== 'money') return { status: 200, html: await areaPage(a, c, area, voice) };
    const head = await areaHead(a, c, 'money', voice), ok = url.searchParams.get('ok') ?? '';
    return { status: 200, html: a.role === 'admin' ? moneyPage(c, await moneyView(a), /^(money\.paid|money\.stripe\.(saved|removed)|money\.stripe\.read:\d{1,6})$/.test(ok) ? ok : undefined, (url.searchParams.get('err') ?? '').slice(0, 300) || undefined, { tab: 'money', head }) : shellPage(c, t(c.lang, 'tab.money'), `${head}<p class="muted">${esc(t(c.lang, 'area.money.admins'))}</p>`, 'money') };
  }
  // Clients (founder, 24 Nov 2026): /chat is the team's own chat with the six helpers across the screen; a client's page is the same screen for that client.
  if (!r.post && thr?.[2] === 'flow') { const d = await teamData(a, c, thr[1]); return { file: { name: 'flow.json', bytes: Buffer.from(JSON.stringify(d)), type: 'application/json', inline: true } }; }
  if (r.post && thr?.[2] === 'talk') {
    // The bar at the bottom: one message to each helper picked. A named helper is honoured by the routing, so the helper's name goes first.
    const f = await r.form(), text = String(f.get('text') ?? '').trim().slice(0, 4000), picked = [...new Set(f.getAll('agent').map(String))].filter((k) => (TEAM as readonly string[]).includes(k));
    if (!text || !picked.length) return { to: `/chat/t/${thr[1]}` };
    const directed = !!(await a.dal.find<{ client_id: string | null }>('chat_threads', { id: thr[1] }))[0]?.client_id || await hasRoom(a, thr[1]);
    const run = (async () => { for (const k of picked) await send(a, directed ? { ...r.deps, noWork: true } : r.deps, `${k} agent, ${text}`, thr[1]); })();
    run.catch(() => undefined);
    await Promise.race([run, new Promise((ok) => setTimeout(ok, 1500))]); // a slow answer shows in the log by itself; a quick refusal is shown
    return { to: `/chat/t/${thr[1]}` };
  }
  if (!r.post && p === '/organisation/settings') return a.role === 'admin' ? { status: 200, html: orgSettingsPage(c, await settingsView(a), url.searchParams.get('q') ?? '', notice(r)) } : { to: '/organisation' };
  if (!r.post && p === '/operations') return { to: '/business' };
  // The briefing room (founder, 21 Nov 2026): called from the workspace, the six helpers read the goal, the ones with a question pulse, the owner answers by voice or text, and ends it when all are clear.
  const rm = p.match(new RegExp(`^/chat/t/(${UUID})/room/(start|state|answer|end)$`));
  if (rm) {
    const reply = (o: unknown): Reply => ({ file: { name: 'room.json', bytes: Buffer.from(JSON.stringify(o)), type: 'application/json', inline: true } });
    const f = r.post ? await r.form() : new URLSearchParams();
    try {
      if (rm[2] === 'start' && r.post) return reply(r.deps.team ? await openRoom(a, r.deps.team, rm[1], f.get('text') ?? '') : { error: 'The team has no model to think with yet, so it cannot be briefed.' });
      if (rm[2] === 'answer' && r.post && r.deps.team) return reply(await answerRoom(a, r.deps.team, rm[1], f.get('agent') ?? '', f.get('text') ?? ''));
      if (rm[2] === 'end' && r.post) { const ok = await endRoom(a, rm[1], { allow: f.getAll('allow').filter((k) => (GRANTABLE as readonly string[]).includes(k)), limit: Number(f.get('limit')) || 0, days: Number(f.get('days')) || 7 }); return reply({ ok, ...(await roomOf(a, rm[1])) }); }
      return reply(await roomOf(a, rm[1]));
    } catch (e) { if (e instanceof AccountError) return reply({ error: e.message }); throw e; }
  }
  if (!r.post && thr?.[2] === 'delete') { try { return { status: 200, html: deletePage(c, (await thread(a, thr[1])).title, thr[1]) }; } catch (e) { if (e instanceof AccountError) return { to: '/chat' }; throw e; } }
  if (!r.post && thr && (!thr[2] || thr[2] === 'client')) { try { return await page('chat', notice(r)); } catch (e) { if (e instanceof AccountError) return { to: '/chat' }; throw e; } }
  // Helper screens (founder, 15 Nov 2026): the list of screens this person may watch, one on a page of its own, its pictures with what happened on it, and taking over and handing back.
  const sc = p.match(new RegExp(`^/screens(?:/(${UUID})(?:/(frame|stream|takeover|input|stop))?)?$`));
  if (sc) {
    const json = (o: unknown): Reply => ({ file: { name: 'screen.json', bytes: Buffer.from(JSON.stringify(o)), type: 'application/json', inline: true } });
    try {
      if (!r.post && !sc[1]) { const th = url.searchParams.get('thread') ?? ''; const ok = new RegExp(`^${UUID}$`).test(th); return json({ screens: screensFor(a, ok ? th : undefined), working: ok ? (await workingIn(a, th, true)).map((w) => w.agent) : [], flow: ok ? await flowOf(a, th) : null, booting: ok && (await a.dal.find<{ thread_id: string | null; status: string; kind: string }>('portal_runs')).some((r) => r.thread_id === th && r.status === 'running' && r.kind !== 'computer') && screensFor(a, th).length === 0 }); }
      if (!r.post && sc[1] && !sc[2]) { const s = screensFor(a).find((x) => x.runId === sc[1]); return s ? { status: 200, html: screenPage(c, s) } : { to: '/chat' }; }
      if (!r.post && sc[1] && sc[2] === 'frame') return json(await frameOf(a, sc[1], Number(url.searchParams.get('after')) || 0, url.searchParams.get('pic') !== '0'));
      if (!r.post && sc[1] && sc[2] === 'stream') { const ac = new AbortController(); r.req.on('close', () => ac.abort()); const up = await streamOf(a, sc[1], ac.signal); if (!up.ok || !up.body) { ac.abort(); return { status: 502, html: 'The screen is not available.' }; } return { stream: { body: up.body, type: up.headers.get('content-type') ?? 'multipart/x-mixed-replace; boundary=frame', abort: () => ac.abort() } }; }
      if (r.post && sc[1] && sc[2] === 'stop') { await requestStop(a, currentRun(a, sc[1]) ?? sc[1]); return { status: 204, html: '' }; }
      if (r.post && sc[1] && sc[2] === 'takeover') { const f = await r.form(); if (f.get('on') === '1') await takeOver(a, sc[1]); else await handBack(a, sc[1]); return { status: 204, html: '' }; }
      if (r.post && sc[1] && sc[2] === 'input') { const f = await r.form(); await drive(a, sc[1], { kind: f.get('kind') as never, x: Number(f.get('x')), y: Number(f.get('y')), text: f.get('text') ?? undefined, key: f.get('key') ?? undefined, dy: Number(f.get('dy')) }); return { status: 204, html: '' }; }
    } catch (e) { if (e instanceof AccountError) return { status: 409, html: e.message }; throw e; }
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
  if (!r.post && p === '/settings/money') { const ok = url.searchParams.get('ok') ?? ''; return a.role === 'admin' ? { status: 200, html: moneyPage(c, await moneyView(a), /^(money\.paid|money\.stripe\.(saved|removed)|money\.stripe\.read:\d{1,6})$/.test(ok) ? ok : undefined, (url.searchParams.get('err') ?? '').slice(0, 300) || undefined) } : { to: '/settings' }; }
  if (r.post && p === '/settings/money/accounting') { await requireAdmin(a); await setFlag(a.dal, 'accounting', true, a.profileId); return { to: '/settings/money' }; }
  if (r.post && (p === '/settings/money/stripe' || p === '/settings/money/stripe/remove' || p === '/settings/money/stripe/read' || p === '/settings/money/stripe/hook' || p === '/settings/money/stripe/hook/remove')) {
    try {
      if (p === '/settings/money/stripe/hook') { await saveWebhookSecret(a, (await r.form()).get('secret') ?? ''); return { to: '/settings/money?ok=money.hook.savedok' }; }
      if (p === '/settings/money/stripe/hook/remove') { await removeWebhookSecret(a); return { to: '/settings/money?ok=money.hook.removedok' }; }
      if (p === '/settings/money/stripe') { await saveStripeKey(a, (await r.form()).get('key') ?? ''); return { to: '/settings/money?ok=money.stripe.saved' }; }
      if (p === '/settings/money/stripe/remove') { await removeStripeKey(a); return { to: '/settings/money?ok=money.stripe.removed' }; }
      await requireAdmin(a);
      return { to: `/settings/money?ok=money.stripe.read:${(await syncStripe(a)).added}` };
    } catch (e) { if (e instanceof AccountError) return { to: `/settings/money?err=${encodeURIComponent(e.message)}` }; throw e; }
  }
  if (!r.post && p === '/settings/portals') return a.role === 'admin' ? { status: 200, html: portalsPage(c, await portalsView(a), url.searchParams.get('ok') ? { ok: url.searchParams.get('ok')! } : undefined) } : { to: '/settings' };
  if (r.post && p === '/mybusiness/start') { const mode = (await r.form()).get('mode'); const th = await beginBusiness(a, mode === 'plan' ? 'plan' : mode === 'surprise' ? 'surprise' : 'ideation');
    if (mode === 'surprise') { // the Admin and Research go and find a gap and fill the whole page (strategy/surprise.ts); it runs in the background and the page fills in by itself
      const goal = surpriseGoal(((await getOrganisation(a))?.country as string | null | undefined) ?? null);
      if (r.deps.team) await startFromChat(a, r.deps.team, 'admin', goal, th, 'Case: surprise me'); else await startTask(a, 'admin', goal, { threadId: th, context: 'Case: surprise me' });
    }
    return { to: '/mybusiness' }; } // the canvas has its own chat box
  if (r.post && p === '/mybusiness/surprise') {
    const th = await switchToSurprise(a);
    const goal = surpriseGoal(((await getOrganisation(a))?.country as string | null | undefined) ?? null);
    if (r.deps.team) await startFromChat(a, r.deps.team, 'admin', goal, th, 'Case: surprise me'); else await startTask(a, 'admin', goal, { threadId: th, context: 'Case: surprise me' });
    return { to: '/mybusiness' };
  }
  if (r.post && p === '/mybusiness/run') { await requireAdmin(a); try { await startRunning(a); } catch (e) { if (e instanceof AccountError) return { to: `/mybusiness?err=${encodeURIComponent(e.message)}` }; throw e; } return { to: '/chat' }; }
  if (r.post && p === '/mybusiness/errand/step') {
    const f = await r.form();
    try { await setStep(a, String(f.get('id') ?? ''), Number(f.get('step')) - 1, String(f.get('to')) as StepStatus, `profile:${a.profileId}`, `profile:${a.profileId}`); } catch (e) { if (!(e instanceof AccountError)) throw e; }
    return { to: '/mybusiness' };
  }
  if (r.post && p === '/mybusiness/stage') { await ideaChosen(a); return { to: '/mybusiness' }; }
  if (!r.post && p === '/mybusiness') { await ensureBizThread(a); return { status: 200, html: myBusinessPage(c, await bizView(a)) }; } // there is always a chat with the Admin here
  if (!r.post && p === '/search') return { status: 200, html: searchPage(c, await searchAll(a, url.searchParams.get('q') ?? '')) };
  // The filing system, kept by the Admin helper: the tree, and two downloads so the business can always take its filing with it.
  // A quote as a document to print or save as a PDF (client-facing numbers only).
  const quoteUrl = p.match(/^\/quote\/([0-9a-f-]{36})$/);
  if (!r.post && quoteUrl) return { status: 200, html: quotePage(c, await quoteDoc(a, quoteUrl[1])) };
  // Artifacts: what the helpers have drawn and written (founder, 16 Nov 2026).
  if (!r.post && p === '/artifacts') {
    const kind = ['diagram', 'document'].find((k) => k === url.searchParams.get('kind')) ?? '', q = (url.searchParams.get('q') ?? '').trim().slice(0, 100).toLowerCase();
    await fileNew(a);
    const codes = new Map((await a.dal.find<{ code: string; ref: string }>('filing_codes', { kind: 'artifact' })).map((x) => [x.ref, x.code])), all = (await listArtifacts(a)).map((x) => artifactView(x, codes));
    return { status: 200, html: artifactsPage(c, { rows: all.filter((x) => (!kind || x.kind === kind) && (!q || `${x.title} ${x.summary ?? ''} ${x.code ?? ''}`.toLowerCase().includes(q))), kind, q, total: all.length }) };
  }
  const art = p.match(new RegExp(`^/artifacts/(${UUID})(?:/file/([a-z]+))?$`));
  if (!r.post && art) {
    if (art[2]) {
      const f = await artifactFile(a, r.storage, art[1], art[2]);
      if (!f) throw new AccountError(t(c.lang, 'art.missing'));
      return { file: { ...f, inline: ['png', 'jpeg', 'svg', 'pdf', 'html'].includes(art[2]) } };
    }
    const x = await getArtifact(a, art[1]);
    if (!x) throw new AccountError(t(c.lang, 'art.missing'));
    return { status: 200, html: artifactPage(c, artifactView(x, new Map())) };
  }
  if (!r.post && p === '/filing') return { to: `/memory?view=browse${url.searchParams.get('q') ? `&q=${encodeURIComponent(url.searchParams.get('q')!)}` : ''}` }; // Filing and Memory are one page now
  if (!r.post && (p === '/filing/month' || p === '/filing/month.csv')) {
    const m = url.searchParams.get('m') ?? previousMonth();
    if (!MONTH.test(m)) return { to: '/filing' };
    const v = await monthView(a, m);
    return p === '/filing/month' ? { status: 200, html: monthPage(c, v) } : { file: { name: `filing-${m}.csv`, bytes: Buffer.from(filingCsv(v)), type: 'text/csv; charset=utf-8' } };
  }
  if (!r.post && p === '/settings/seed.json' && a.role === 'admin') { const x = await makeSeed(a); return { file: { name: x.filename, bytes: Buffer.from(x.json), type: 'application/json; charset=utf-8' } }; }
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
  if (!r.post) return ['chat', 'business', 'memory', 'settings'].includes(tab) ? page(tab, notice(r)) : undefined;
  const homeKey = (['chat', 'business', 'memory', 'operations', 'settings'] as const).find((x) => p.startsWith(`/${x}/`));
  if (!homeKey) return undefined;
  const home = homeKey === 'operations' ? 'business' : homeKey;
  try {
    if (thr && thr[2] && thr[2] !== 'share' && thr[2] !== 'unshare') { const cid = (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: thr[1] }))[0]?.client_id; if (cid) await pickUp(a, cid); } // working on a client makes it yours too
    const sa = p.match(new RegExp(`^/chat/t/(${UUID})/stop-all$`));
    if (sa && r.post) { await stopThread(a, sa[1]); return { to: `/chat/t/${sa[1]}` }; }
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
    // The workspace home (founder, 22 Nov 2026): pull clients from the mailbox (each client who writes gets a session by itself), or start a briefing from a goal (a new session opens with the room).
    if (p === '/chat/pull' && r.post) {
      try {
        await requireAdmin(a);
        const boxes = (await listMailboxes(a.dal)).filter((m) => m.status === 'connected');
        if (!boxes.length) throw new AccountError(t(c.lang, 'chat.pullNone'));
        if (!r.deps.assist) throw new AccountError(t(c.lang, 'mail.noAssist'));
        const before = (await a.dal.find('counterparties', { type: 'client' })).length;
        let imported = 0, problem: string | undefined;
        for (const m of boxes) { const res = await pullMailbox(a.dal, m.connection_id, { st: r.storage, assist: r.deps.assist, router: pendingRouter, jev: r.deps.jev, writer: r.deps.writer, quoter: r.deps.quoter }); imported += res.imported; problem ??= res.error; }
        const added = (await a.dal.find('counterparties', { type: 'client' })).length - before;
        return page('chat', problem ? { error: t(c.lang, 'mail.pullProblem', { error: problem }) } : { ok: t(c.lang, 'chat.pulled', { n: String(imported), clients: String(added) }) });
      } catch (e) { if (e instanceof AccountError) return page('chat', { error: e.message }, 400); throw e; }
    }
    if (p === '/chat/briefing' && r.post) {
      try {
        const goal = ((await r.form()).get('text') ?? '').trim().slice(0, 1000);
        if (!goal) throw new AccountError(t(c.lang, 'chat.briefEmpty'));
        if (!r.deps.team) throw new AccountError(t(c.lang, 'room.noModel'));
        const id = await newThread(a, { title: goal.replace(/\s+/g, ' ').slice(0, 60), agent: null });
        await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: a.profileId, thread_id: id, agent: null, content: goal }); // the goal is the first thing on record
        await openRoom(a, r.deps.team, id, goal);
        return { to: `/chat/t/${id}` };
      } catch (e) { if (e instanceof AccountError) return page('chat', { error: e.message }, 400); throw e; }
    }
    if (p === '/chat/start') { return { to: `/chat/t/${await startSession(a, r.deps, (await r.form()).get('text') ?? '')}` }; }
    if (thr?.[2] === 'delete' && r.post) { await deleteSession(a, thr[1]); await closeRoom(a, thr[1]); await stopThread(a, thr[1]); return { to: '/chat' }; } // hidden, never erased
    if (thr?.[2] === 'endbrief' && r.post) { await endBriefings(a, thr[1]); await closeRoom(a, thr[1]); await stopThread(a, thr[1]); return { to: `/chat/t/${thr[1]}` }; } // Stop: the grants end and the work stops
    if (thr?.[2] === 'send') {
      // The box at the bottom sends text, a file, or both. A plain form post (no file) works too.
      const fd = (r.req.headers['content-type'] ?? '').startsWith('multipart/') ? await upload(r) : await r.form();
      const file = fd.get('file'), picks = fd.getAll('pick').map(String);
      const text = (picks.length ? `${String(fd.get('q') ?? '').trim()}${fd.get('q') ? ' ' : ''}${picks.join(', ')}` : String(fd.get('text') ?? '')).trim().slice(0, 4000); // ticked choices from a helper's question
      const hasFile = file instanceof File && !!file.name;
      const directed = !!(await a.dal.find<{ client_id: string | null }>('chat_threads', { id: thr[1] }))[0]?.client_id || await hasRoom(a, thr[1]); // a client's workspace is directed by briefings; typing there asks, answers and decides, but never starts team work
      if (hasFile) {
        const up = await uploadDocument(a, r.storage, r.deps.jev, { filename: basename(file.name), bytes: Buffer.from(await file.arrayBuffer()) });
        const meeting = up.documentId ? await handleUpload(a, { jev: r.deps.jev, ask: r.deps.ask, writer: r.deps.writer, st: r.storage }, thr[1], { documentId: up.documentId }) : { handled: false };
        void meeting.finished?.catch(() => undefined); // the minutes are written while the person does something else
        if (r.deps.assist && !meeting.handled) void processPending(a, r.storage, r.deps.assist).then(() => proposePricesAll(a.dal)).catch(() => undefined);
      }
      const back = String(fd.get('next') ?? url.searchParams.get('next') ?? '') === '/mybusiness'; // the My business chat box sends from its own page and comes back to it
      if (text || !hasFile) {
        const run = send(a, directed ? { ...r.deps, noWork: true } : r.deps, text, thr[1]);
        if (back) { run.catch((e) => a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: e instanceof AccountError ? e.message : 'Something went wrong on my side and I could not answer. Nothing was changed. Please try again.', label: null, agent: 'admin', thread_id: thr[1] }).catch(() => undefined)); await Promise.race([run, new Promise((ok) => setTimeout(ok, 1500))]); } // a slow answer arrives by itself (live update); a quick refusal is shown
        else await run;
      }
      return back ? { to: '/mybusiness' } : hasFile ? done(`/chat/t/${thr[1]}`, 'chat.fileReceived') : { to: `/chat/t/${thr[1]}` };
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
      const said = ((await r.form()).get('prompt') ?? '').trim() || 'Set up from my work mail.'; // nobody has to type it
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
    if (p === '/settings/mfa/start') return { status: 200, html: userSettingsPage(c, await settingsView(a, await startMfa(a))) };
    if (p === '/settings/profile') { const f = await r.form(); await updateProfile(a, { name: f.get('name') ?? '', phone: f.get('phone') ?? '' }); return done('/settings', 'profile.saved'); }
    if (p === '/settings/password') { const f = await r.form(); await changePassword(a, f.get('current') ?? '', f.get('next') ?? ''); return { to: '/login' }; } // every sign-in ends, so the new password is used at once
    if (p === '/settings/signout-all') { await logoutEverywhere(a); return { to: '/login' }; }
    if (p === '/settings/mfa/confirm') { await confirmMfa(a, ((await r.form()).get('code') ?? '').trim()); return done('/settings', 'mfa.enabled'); }
    if (p === '/settings/offer/accept') { await acceptRoleOffer(a); return { to: '/inbox?ok=members.offerAccepted' }; }
    if (p === '/settings/stages') { await setStages(a, ((await r.form()).get('stages') ?? '').split(/\r?\n/)); return done('/settings', 'settings.saved'); }
    if (p === '/settings/autopilot/kind') { const f = await r.form(); await setKindRevoked(a, String(f.get('kind')), f.get('stop') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/allowance/routine') { await allowRoutine(a); return done('/settings', 'settings.saved'); }
    if (p === '/settings/allowance') { const f = await r.form(); await setAllowance(a, f.getAll('kind').map(String), Number(f.get('limit') || 0), String(f.get('currency') || 'MYR'), Number(f.get('daily') || 0), f.get('silence') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/autopilot') { await setAutopilot(a, (await r.form()).get('on') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/sending') { await setSending(a, (await r.form()).get('on') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/away') {
      const f = await r.form(), until = new Date(`${f.get('until') ?? ''}T23:59:59`);
      if (Number.isNaN(until.getTime())) throw new AccountError('Pick the day you are back.');
      await delegate(a, f.get('to') ?? '', until);
      return done('/settings', 'away.set');
    }
    if (p === '/settings/away/end') { for (const d of await a.dal.find<{ id: string; revoked_at: Date | null }>('delegations', { delegator_id: a.profileId })) if (!d.revoked_at) await revokeDelegation(a, d.id); return done('/settings', 'away.ended'); }
    if (p === '/settings/restore') { await restoreAll(a, (await r.form()).get('export') ?? ''); return done('/settings', 'restore.done'); }
    if (p === '/settings/handover') { await handOver(a, (await r.form()).get('to') ?? ''); return { to: '/login' }; }
    if (p === '/settings/seed') { await applySeed(a, (await r.form()).get('seed') ?? ''); return done('/settings', 'seed.loaded'); }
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
    const pa = p.match(new RegExp(`^/settings/portals/(${UUID})/allow$`));
    if (pa) { await setSiteAllow(a, pa[1], (await r.form()).getAll('word').map(String)); return { to: '/settings/portals?ok=settings.saved' }; }
    const ps = p.match(new RegExp(`^/settings/portals/(${UUID})/(paused|approved|retired)$`));
    if (ps) { await setPortalStatus(a, ps[1], ps[2] as 'paused' | 'approved' | 'retired'); return { to: '/settings/portals' }; }
    const pr = p.match(new RegExp(`^/settings/portals/recipe/(${UUID})/(approve|retire)$`));
    if (pr) { await decideRecipe(a, pr[1], pr[2] as 'approve' | 'retire'); return { to: '/settings/portals' }; }
    const mp = p.match(new RegExp(`^/settings/money/paid/(${UUID})$`));
    if (mp) { await markSupplierPaid(a, mp[1]); return { to: '/settings/money?ok=money.paid' }; }
    if (p === '/settings/objectives/add') { const f = await r.form(); await addObjective(a, f.get('title') ?? '', f.get('due') ?? ''); return done('/settings', 'objectives.added'); }
    const oc = p.match(new RegExp(`^/settings/objectives/(${UUID})/(met|dropped)$`));
    if (oc) { await closeObjective(a, oc[1], oc[2] as 'met' | 'dropped'); return done('/settings', 'objectives.closed'); }
    const mr = p.match(new RegExp(`^/settings/moves/(${UUID})/result$`));
    if (mr) { const f = await r.form(); await recordResult(a, mr[1], f.get('result') === 'worked' ? 'worked' : 'failed', f.get('said') ?? '', f.get('lesson') ?? ''); return done('/settings', 'objectives.saved'); }
    if (p === '/settings/goals/add') { const f = await r.form(); await addGoal(a, f.get('kind') ?? '', Number(f.get('n'))); return done('/settings', 'goals.added'); }
    const gr = p.match(new RegExp(`^/settings/goals/(${UUID})/remove$`));
    if (gr) { await removeGoal(a, gr[1]); return done('/settings', 'goals.removed'); }
    if (p === '/settings/payments') { await setPaymentsNeedCheck(a, (await r.form()).get('on') === '1'); return done('/settings', 'settings.saved'); }
    if (p === '/settings/company') { const f = await r.form(); await setCompany(a, { name: f.get('name') ?? '', details: f.get('details') ?? '', terms: f.get('terms') ?? '' }); return done('/settings', 'settings.saved'); }
    if (p === '/settings/fx') { const f = await r.form(); await setFxRate(a, { from: f.get('from') ?? '', to: f.get('to') ?? '', rate: Number(f.get('rate')) }); return done('/settings', 'settings.saved'); }
    if (p === '/settings/computer-limit') { await setComputerLimit(a, Number((await r.form()).get('minutes'))); return done('/settings', 'settings.saved'); }
    if (p === '/settings/timezone') { await setUtcOffset(a, Number((await r.form()).get('hours'))); return done('/settings', 'settings.saved'); }
    if (p === '/settings/alert-email') { await setAlertEmail(a, (await r.form()).get('email') ?? ''); return done('/settings', 'settings.saved'); }
    if (p === '/settings/spend-caps') { const f = await r.form(); const n = (k: string) => (f.get(k) ?? '').trim() === '' ? null : Number(f.get(k)); await setSpendCaps(a, { action: n('action'), day: n('day') }); return done('/settings', 'settings.saved'); }
    if (p === '/settings/money-limit') { await setMoneyLimit(a, Number((await r.form()).get('amount') || 0)); return done('/settings', 'settings.saved'); }
    if (p === '/settings/computer/key') { const key = await newConnectorKey(a); return { status: 200, html: shellPage(c, t(c.lang, 'desk.title'), `<h1>${esc(t(c.lang, 'desk.title'))}</h1><p>${esc(t(c.lang, 'desk.keyNote'))}</p><p><code>${esc(key)}</code></p><p><a href="/organisation/settings">${esc(t(c.lang, 'settings.save'))}</a></p>`, 'settings') }; }
    if (p === '/settings/computer/list') { await sendLocalJob(a, { kind: 'list_folder', folder: (await r.form()).get('folder') ?? '' }); return done('/settings', 'desk.sent'); }
    if (p === '/settings/model') { await setModelChoice(a, (await r.form()).get('model') ?? ''); return done('/settings', 'settings.saved'); }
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
          return { st: r.storage, assist: r.deps.assist, router: pendingRouter, jev: r.deps.jev, writer: r.deps.writer, quoter: r.deps.quoter };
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
        if (m?.[2] === 'folders/load') return { status: 200, html: orgSettingsPage(c, await settingsView(a, undefined, { id: id(m), folders: await availableFolders(a, id(m), mail()) })) };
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
        if (m?.[2] === 'choose') { const got = await browse(a, id(m), {}); return { status: 200, html: orgSettingsPage(c, await settingsView(a, undefined, undefined, { id: id(m), files: got.files.map((f) => ({ id: f.id, name: f.name, folder: f.folder })), calendars: got.calendars, suggested: got.suggested })) }; }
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

export const tidyAllAct = (a: Actor, action: 'archive' | 'keep') => tidyAll(a, action);
export const approveRoutineAct = (a: Actor) => approveAllGeneral(a);
export const approveSelectedAct = (a: Actor, ids: string[]) => approveSelected(a, ids);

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
