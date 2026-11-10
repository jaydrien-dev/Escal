import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { mayAsk } from '../config/asks.ts';
import { ROUTE_LABELS } from '../decisions/jev.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Definition } from './definition.ts';

// Evidence first (Session 13C, spec 7.7). The Builder drafts a workflow from what the business already does, and people
// only react: Yes, Change or Not sure. Nothing here calls a model and nothing is read that was not already ingested. Grouping
// uses the labels Jev gave each item when it was routed, and counts.

export interface DigestLine { text: string; seen: number; sources: string[] }
export interface Digest { lines: DigestLine[]; messages: number; uploads: number; since: string | null }

type Mail = { connection_id: string; folder: string; document_id: string; sender: string | null; thread_key: string | null; sent_at: Date | string };
const DOC = /source_document:([0-9a-f-]{36})/i;
const at = (m: Mail) => new Date(m.sent_at).getTime();
const count = <T>(xs: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return m; };
const median = (xs: number[]) => { const s = [...xs].sort((p, q) => p - q); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

// How far back to read is an open decision (master.md, Session 13C): with no limit given, everything ingested is read.
export async function buildDigest(dal: TenantDal, o: { sinceDays?: number | null; now?: Date } = {}): Promise<Digest> {
  const sentBy = new Map((await dal.find<{ connection_id: string; sent_folders: string[] }>('mailboxes')).map((b) => [b.connection_id, new Set(b.sent_folders)]));
  const cutoff = o.sinceDays ? (o.now ?? new Date()).getTime() - o.sinceDays * 86_400_000 : -Infinity;
  const mails = (await dal.find<Mail>('mail_messages')).filter((m) => at(m) >= cutoff);

  // Anything a privacy rule kept out, in the message or in one of its attachments, is left out whole, and nothing says so.
  const kept = new Set<string>();
  for (const e of await dal.find<{ entity: string; source: string | null }>('audit_log', { action: 'memory.withheld' })) for (const s of [e.entity, e.source ?? '']) { const d = s.match(DOC)?.[1]; if (d) kept.add(d); }
  for (const i of await dal.find<{ document_id: string | null }>('memory_items', { status: 'withheld' })) if (i.document_id) kept.add(i.document_id);
  const docs = await dal.find<{ id: string; type: string; parent_id: string | null; filename: string }>('source_documents');
  const children = count(docs.filter((d) => d.parent_id), (d) => d.parent_id!);
  const clean = (m: Mail) => ![m.document_id, ...(children.get(m.document_id) ?? []).map((c) => c.id)].some((id) => kept.has(id));

  const labelOf = new Map<string, string>();
  for (const e of await dal.find<{ entity: string; after: { label?: string } | null }>('audit_log', { action: 'document.routed' })) { const d = e.entity.match(DOC)?.[1]; if (d && e.after?.label) labelOf.set(d, e.after.label); }
  const withFacts = new Set((await dal.find<{ document_id: string | null }>('memory_items', { status: 'current' })).map((i) => i.document_id));

  const sentMail = mails.filter((m) => sentBy.get(m.connection_id)?.has(m.folder) && clean(m));
  const inbound = mails.filter((m) => !sentBy.get(m.connection_id)?.has(m.folder) && clean(m));
  const repliesTo = count(sentMail.filter((m) => m.thread_key), (m) => m.thread_key!);
  const ref = (id: string) => `source_document:${id}`;
  const lines: DigestLine[] = [];

  for (const [label, group] of count(inbound, (m) => labelOf.get(m.document_id) ?? 'unsorted')) {
    const n = group.length, docsOf = (ms: Mail[]) => [...new Set(ms.map((m) => ref(m.document_id)))].sort();
    lines.push({ text: `${n} incoming items were sorted as: ${ROUTE_LABELS[label] ?? 'not sorted yet'}`, seen: n, sources: docsOf(group) });
    const senders = [...count(group.filter((m) => m.sender), (m) => m.sender!)].sort((p, q) => q[1].length - p[1].length).slice(0, 5);
    for (const [who, ms] of senders) lines.push({ text: `${ms.length} of those came from ${who}`, seen: ms.length, sources: docsOf(ms) });

    const answered = group.map((m) => ({ m, r: (repliesTo.get(m.thread_key ?? '') ?? []).filter((x) => at(x) >= at(m)).sort((p, q) => at(p) - at(q))[0] })).filter((x) => x.r);
    if (answered.length) {
      const h = median(answered.map((x) => (at(x.r) - at(x.m)) / 3_600_000));
      lines.push({
        text: `${answered.length} of those were followed by a reply from the business, usually within ${h < 1 ? 'an hour' : `${Math.round(h)} hours`}`,
        seen: answered.length, sources: [...new Set([...docsOf(answered.map((x) => x.m)), ...answered.map((x) => ref(x.r.document_id))])].sort(),
      });
    }
    const kinds = count(group.flatMap((m) => [...new Set((children.get(m.document_id) ?? []).map((c) => c.type))].map((type) => ({ m, type }))), (x) => x.type);
    for (const [type, xs] of kinds) lines.push({ text: `${xs.length} of those came with a ${type} attachment`, seen: xs.length, sources: docsOf(xs.map((x) => x.m)) });
    const facts = group.filter((m) => [m.document_id, ...(children.get(m.document_id) ?? []).map((c) => c.id)].some((id) => withFacts.has(id)));
    if (facts.length) lines.push({ text: `${facts.length} of those led to saved facts in memory`, seen: facts.length, sources: docsOf(facts) });
  }
  // Not everything arrives by mail. Documents people add themselves (in chat or in Memory) are evidence too: what kinds there are, and
  // whether they led to saved facts. Anything a privacy rule kept out is left out, as above.
  const mailDocs = new Set((await dal.find<{ document_id: string }>('mail_messages')).map((m) => m.document_id));
  const added = docs.filter((d) => !d.parent_id && !mailDocs.has(d.id) && !kept.has(d.id));
  if (added.length) {
    const types = [...count(added, (d) => d.type)].map(([t, xs]) => `${xs.length} ${t}`).join(', ');
    lines.push({ text: `${added.length} document${added.length === 1 ? ' was' : 's were'} added by people (${types})`, seen: added.length, sources: added.map((d) => ref(d.id)).sort() });
    const led = added.filter((d) => withFacts.has(d.id));
    if (led.length) lines.push({ text: `${led.length} of those led to saved facts in memory`, seen: led.length, sources: led.map((d) => ref(d.id)).sort() });
  }
  const first = inbound.length ? new Date(Math.min(...inbound.map(at))).toISOString().slice(0, 10) : null;
  return { lines, messages: inbound.length, uploads: added.length, since: first };
}

// How many of the steps rest on a line that really is in the digest. A draft that rests on too little is not shown as a plan.
export function evidenceCoverage(def: Definition, cited: unknown, digest: Digest): number {
  const c = (cited && typeof cited === 'object' ? cited : {}) as Record<string, unknown>;
  const backed = def.steps.filter((s) => Array.isArray(c[s.id]) && (c[s.id] as unknown[]).some((n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= digest.lines.length));
  return def.steps.length ? backed.length / def.steps.length : 0;
}

// The ids of the steps that cite no real line of the digest.
export function uncitedSteps(def: Definition, cited: unknown, digest: Digest): string[] {
  const c = (cited && typeof cited === 'object' ? cited : {}) as Record<string, unknown>;
  return def.steps.filter((s) => !(Array.isArray(c[s.id]) && (c[s.id] as unknown[]).some((n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= digest.lines.length))).map((s) => s.id);
}

export const digestText = (d: Digest) => d.lines.map((l, i) => `${i + 1}. ${l.text} (${l.seen})`).join('\n');

// --- What each drafted step rests on, and the one question at a time ---------------------------------------------------------

type Review = { id: string; workflow_version_id: string; step_id: string; evidence: string | null; sources: string[]; answer: 'yes' | 'change' | 'not_sure' | null };

// `cited` maps a step id to the digest line numbers (1-based) the drafter says it rests on. Numbers that are not in the digest are
// ignored, so a step can only cite evidence that exists. A step with none is stored with no evidence: it starts Unconfirmed.
export async function recordReviews(dal: TenantDal, versionId: string, def: Definition, cited: unknown, digest: Digest): Promise<void> {
  const c = (cited && typeof cited === 'object' ? cited : {}) as Record<string, unknown>;
  for (const s of def.steps) {
    const nums = Array.isArray(c[s.id]) ? (c[s.id] as unknown[]) : [];
    const used = [...new Set(nums.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= digest.lines.length))].map((n) => digest.lines[n - 1]);
    const evidence = used.length ? `Seen ${Math.max(...used.map((l) => l.seen))} times${digest.since ? ` since ${digest.since}` : ''}: ${used.map((l) => l.text).join('; ')}.` : null;
    await dal.insert('step_reviews', { id: randomUUID(), workflow_version_id: versionId, step_id: s.id, evidence, sources: [...new Set(used.flatMap((l) => l.sources))].sort() });
  }
  await askNext(dal, versionId);
}

// One page, not a quiz (the laziness rule). All the steps still waiting for an answer, up to seven, on one card; each is already
// "Looks right" and the admin ticks only what needs changing. Held back by the daily cap or by an open card; asked again later.
const PAGE = 7;
export async function askNext(dal: TenantDal, versionId: string): Promise<string | null> {
  if ((await dal.find('inbox_items', { kind: 'step_question', status: 'open' })).length || !(await mayAsk(dal))) return null;
  const [v] = await dal.find<{ definition: Definition }>('workflow_versions', { id: versionId });
  const reviews = await dal.find<Review>('step_reviews', { workflow_version_id: versionId });
  const waiting = (v?.definition.steps ?? []).flatMap((s) => { const r = reviews.find((x) => x.step_id === s.id); return r && r.answer === null ? [{ id: s.id, label: s.label, evidence: r.evidence }] : []; });
  if (!waiting.length) return null;
  const id = randomUUID();
  const backed = (v?.definition.steps ?? []).filter((s) => reviews.find((x) => x.step_id === s.id)?.evidence).length, total = v?.definition.steps.length ?? 0;
  await dal.insert('inbox_items', { id, kind: 'step_question', ref_id: versionId, detail: { change: `Does this plan look right? ${backed} of ${total} steps rest on what I saw in your mail and documents. Tick anything that needs changing.`, steps: waiting.slice(0, PAGE), more: Math.max(0, waiting.length - PAGE) } });
  return id;
}

// One tap answers the whole page. "Looks right" confirms every step except the ones ticked, which are marked to change. "Not sure"
// leaves them all Unconfirmed. Admins answer (a draft is seen by admins only). Audited. Then the next page, if any, within the cap.
export async function answerStep(a: Actor, inboxId: string, answer: string, changed: string[] = []): Promise<void> {
  await requireAdmin(a);
  if (answer !== 'yes' && answer !== 'not_sure') throw new AccountError('Choose Looks right or Not sure.');
  const [card] = await a.dal.find<{ ref_id: string; detail: { steps: { id: string }[] } }>('inbox_items', { id: inboxId, kind: 'step_question', status: 'open' });
  if (!card) throw new AccountError('This question was already answered.');
  if (!(await a.dal.update('inbox_items', { status: 'resolved', resolution: answer, decided_by: a.profileId, decided_at: new Date().toISOString() }, { id: inboxId, status: 'open' }))) throw new AccountError('This question was already answered.');
  for (const s of card.detail.steps) {
    const [r] = await a.dal.find<Review>('step_reviews', { workflow_version_id: card.ref_id, step_id: s.id });
    if (!r || r.answer !== null) continue;
    const mine = answer === 'not_sure' ? 'not_sure' : changed.includes(s.id) ? 'change' : 'yes';
    await a.dal.update('step_reviews', { answer: mine, answered_at: new Date().toISOString() }, { id: r.id });
    await appendAudit(a.dal, { actor: a.profileId, action: 'workflow.step_answered', entity: `workflow_version:${card.ref_id}`, after: { step: s.id, answer: mine }, workflow_version: card.ref_id });
  }
  await askNext(a.dal, card.ref_id);
}

// For the plan: what a step rests on and whether anyone has confirmed it. Only a Yes confirms.
export async function stepReviews(dal: TenantDal, versionId: string): Promise<Map<string, { evidence: string | null; confirmed: boolean }>> {
  return new Map((await dal.find<Review>('step_reviews', { workflow_version_id: versionId })).map((r) => [r.step_id, { evidence: r.evidence, confirmed: r.answer === 'yes' }]));
}
