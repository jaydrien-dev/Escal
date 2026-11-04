import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { classifyRisk, type Jev } from '../decisions/jev.ts';
import type { Storage } from '../extraction/extract.ts';
import { ingest } from '../ingestion/ingest.ts';

// Shared memory (spec 11A). Rules that hold everywhere in this file:
// - only a 'current' item is used; proposed, conflicting, rejected and superseded items never are;
// - an item is never overwritten: a new version supersedes it and the old one stays in history;
// - Jev assigns the risk tier; a person approves; nothing is picked silently.

export type Trust = 'verified' | 'employee_provided' | 'agent_observed';
export type Tier = 'money' | 'commitments' | 'identity' | 'general';
export const REASONS = ['wrong_value', 'wrong_source', 'outdated', 'wrong_entity', 'other'] as const;
export type Reason = (typeof REASONS)[number];

export const TRUST_LABEL: Record<Trust, string> = {
  verified: 'Verified',
  employee_provided: 'Unverified (uploaded, not checked yet)',
  agent_observed: 'Proposal (observed by an agent, not confirmed)',
};

export interface Item {
  id: string; type: 'document' | 'fact' | 'observation'; entity_key: string | null; field: string | null; value: unknown;
  unit: string | null; currency: string | null; valid_from: Date | string | null; valid_to: Date | string | null;
  trust_level: Trust; risk_tier: Tier | null; source_reference: string; author: string;
  status: 'proposed' | 'current' | 'superseded' | 'rejected' | 'conflict'; supersedes_id: string | null;
  approved_by: string | null; document_id: string | null; restricted: boolean; auto_accepted: boolean;
}
interface InboxRow { id: string; kind: string; memory_item_id: string; other_item_id: string | null; status: string }

const fail = (m: string): never => { throw new AccountError(m); };
const iso = (d: Date) => d.toISOString();
const day = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString().slice(0, 10));
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const isAgent = (author: string) => author.startsWith('agent:');
const load = async (a: Actor, id: string): Promise<Item> => (await a.dal.find<Item>('memory_items', { id }))[0] ?? fail('no such memory item');

// Restricted items (pricing, HR) are seen by admins and by whoever added them. A hidden item looks like a missing one.
const canSee = (a: Actor, i: Pick<Item, 'restricted' | 'author'>) => !i.restricted || a.role === 'admin' || i.author === a.profileId;
const seen = async (a: Actor, id: string): Promise<Item> => {
  const i = await load(a, id);
  return canSee(a, i) ? i : fail('no such memory item');
};

// --- Reading -----------------------------------------------------------------------------------

export const withLabel = (i: Item) => ({ ...i, trust_label: TRUST_LABEL[i.trust_level] });

export async function listItems(a: Actor, where: Record<string, unknown> = {}) {
  return (await a.dal.find<Item>('memory_items', where)).filter((i) => canSee(a, i)).map(withLabel);
}

// The value agents may use for a key: the current fact, with its trust label. Never a proposal.
export async function getFact(a: Actor, entityKey: string, field: string) {
  return (await listItems(a, { type: 'fact', entity_key: entityKey, field, status: 'current' }))[0];
}

// --- Adding ------------------------------------------------------------------------------------

export interface NewItem {
  type: 'fact' | 'observation';
  entityKey?: string; field?: string; value: unknown; unit?: string; currency?: string;
  validFrom?: string; validTo?: string; // YYYY-MM-DD
  sourceReference: string; documentId?: string;
  author?: string; // a profile id (default: the actor) or 'agent:<name>'
}

const card = (change: string, i: Item, extra: Record<string, unknown> = {}) => ({
  change, after: i.value, source: i.source_reference, risk_tier: i.risk_tier, trust: TRUST_LABEL[i.trust_level], ...extra,
});
async function raise(a: Actor, kind: string, item: string, other: string | null, detail: object, suggested: string | null = null) {
  const id = randomUUID();
  await a.dal.insert('inbox_items', { id, kind, memory_item_id: item, other_item_id: other, detail, suggested_action: suggested });
  return id;
}

// A new item. Jev gives it a risk tier; then one of:
//  - same key as the current fact, different employee or earlier start date: conflict (both held back, Inbox);
//  - otherwise: proposed, waiting for a person (a supersession proposal when the key already has a current fact);
//  - general tier, exception-only workflow, not from an agent, and Jev sure: accepted at once (reversible).
export async function addItem(a: Actor, jev: Jev, n: NewItem, opts: { workflowId?: string } = {}) {
  const author = n.author ?? a.profileId;
  if (!n.sourceReference?.trim()) fail('every memory item needs a source reference');
  if (n.type === 'fact' && (!n.entityKey || !n.field)) fail('a fact needs an entity key and a field');
  let restricted = false, verifiedDoc: Item | undefined;
  if (n.documentId) {
    const [doc] = await a.dal.find<Item>('memory_items', { type: 'document', document_id: n.documentId });
    if (!doc || !canSee(a, doc)) fail('no such document');
    restricted = doc.restricted;
    if (doc.trust_level === 'verified') verifiedDoc = doc;
  }
  const trust: Trust = isAgent(author) ? 'agent_observed' : 'employee_provided';
  const d = await classifyRisk(a, jev, { type: n.type, entity_key: n.entityKey, field: n.field, value: n.value, unit: n.unit, currency: n.currency });
  const tier = d.ok ? (d.label as Tier) : null;

  const cur = n.type === 'fact'
    ? (await a.dal.find<Item>('memory_items', { type: 'fact', entity_key: n.entityKey, field: n.field, status: 'current' }))[0]
    : undefined;
  if (cur && JSON.stringify(cur.value) === JSON.stringify(n.value) && (cur.unit ?? null) === (n.unit ?? null) && (cur.currency ?? null) === (n.currency ?? null)
    && day(cur.valid_from) === (n.validFrom ?? null) && day(cur.valid_to) === (n.validTo ?? null)) {
    return { id: cur.id, status: 'unchanged' as const };
  }
  const earlier = !!(cur && n.validFrom && cur.valid_from && n.validFrom < day(cur.valid_from)!);
  const conflict = !!cur && (cur.author !== author || earlier);
  let auto = false;
  if (!conflict && tier === 'general' && trust !== 'agent_observed' && opts.workflowId) {
    const [wf] = await a.dal.find<{ approval_mode: string }>('workflows', { id: opts.workflowId });
    auto = wf?.approval_mode === 'exception_only';
  }
  // A fact taken from a verified document is verified with it, but only when Jev rates it general:
  // money, commitments and identity always need a person (CLAUDE.md). A conflict is never settled silently.
  const viaDoc = !!verifiedDoc && !conflict && tier === 'general';
  auto ||= viaDoc;
  const status = conflict ? 'conflict' : auto ? 'current' : 'proposed';
  const id = randomUUID();
  await a.dal.insert('memory_items', {
    id, type: n.type, entity_key: n.entityKey ?? null, field: n.field ?? null, value: json(n.value), unit: n.unit ?? null,
    currency: n.currency ?? null, valid_from: n.validFrom ?? null, valid_to: n.validTo ?? null, trust_level: viaDoc ? 'verified' : trust, risk_tier: tier,
    source_reference: n.sourceReference, author, status, supersedes_id: cur?.id ?? null, document_id: n.documentId ?? null,
    restricted, auto_accepted: auto, approved_by: viaDoc ? verifiedDoc!.approved_by : null,
  });
  await appendAudit(a.dal, {
    actor: author, action: `memory.${auto ? 'auto_accepted' : conflict ? 'conflict' : 'proposed'}`, entity: `memory_item:${id}`,
    after: { status, risk_tier: tier, supersedes: cur?.id ?? null, value: n.value }, source: n.sourceReference,
  });
  const item = await load(a, id);
  const tierNote = d.ok ? `Jev: ${tier}.` : d.reason;
  if (conflict) {
    await a.dal.update('memory_items', { status: 'conflict' }, { id: cur!.id });
    const why = earlier ? 'The new item starts before the current one.' : 'Two different people gave different values.';
    const inboxId = await raise(a, 'conflict', id, cur!.id, card(`Conflict on ${n.entityKey} / ${n.field}. ${why} Neither is used until you choose.`, item, { before: cur!.value, tier_note: tierNote }));
    return { id, status, inboxId };
  }
  if (auto) {
    if (cur) await a.dal.update('memory_items', { status: 'superseded' }, { id: cur.id });
    return { id, status };
  }
  const change = cur ? `Replace the ${n.field} of ${n.entityKey}?` : `Add ${n.type === 'fact' ? `${n.field} of ${n.entityKey}` : 'an observation'} to memory?`;
  const inboxId = await raise(a, 'memory_approval', id, null, card(change, item, { before: cur?.value ?? null, tier_note: tierNote }));
  return { id, status, inboxId };
}

// --- Deciding ----------------------------------------------------------------------------------

export type MemoryAccess = 'any_employee' | 'admin_only';

// Admin only (updateOrganisation checks and audits it). Default: any employee may decide memory Inbox items.
export async function setMemoryApprovalAccess(a: Actor, mode: MemoryAccess) {
  if (mode !== 'any_employee' && mode !== 'admin_only') fail('unknown memory approval access');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, memory_approval: mode } });
}

// Admins (with MFA) always may. An employee may unless an admin restricted it, only for items they can see,
// and never for an item they added themselves.
async function openInbox(a: Actor, id: string, kind: string): Promise<InboxRow> {
  const [row] = await a.dal.find<InboxRow>('inbox_items', { id });
  if (a.role === 'admin') await requireAdmin(a);
  else {
    const settings = ((await getOrganisation(a))?.settings ?? {}) as { memory_approval?: MemoryAccess };
    if (settings.memory_approval === 'admin_only') fail('admin only');
    const item = row && (await a.dal.find<Item>('memory_items', { id: row.memory_item_id }))[0];
    if (item && (!canSee(a, item) || (kind !== 'affected_by_correction' && item.author === a.profileId))) fail('not allowed to decide this item');
  }
  if (!row || row.kind !== kind) fail('no such inbox item');
  if (row.status !== 'open') fail('already decided');
  return row;
}
async function resolve(a: Actor, row: InboxRow, resolution: string, at = new Date()) {
  if (!(await a.dal.update('inbox_items', { status: 'resolved', resolution, decided_by: a.profileId, decided_at: iso(at) }, { id: row.id, status: 'open' }))) fail('already decided');
}

// The item becomes the current, verified version; the one it replaces is kept as history. Outputs that
// used the old value are then listed in the Inbox (never changed).
async function takeEffect(a: Actor, item: Item, tier?: Tier, fromConflict = false) {
  const pred = item.supersedes_id ? await load(a, item.supersedes_id) : undefined;
  if (pred && pred.status !== 'current' && !(fromConflict && pred.status === 'conflict')) fail('the item this replaces has changed since; submit it again');
  const risk = item.risk_tier ?? tier ?? fail('choose a risk tier for this item');
  await a.dal.update('memory_items', { status: 'current', trust_level: 'verified', approved_by: a.profileId, risk_tier: risk }, { id: item.id });
  if (pred) {
    await a.dal.update('memory_items', { status: 'superseded' }, { id: pred.id });
    await propagate(a, pred, item);
  }
}

export async function approveItem(a: Actor, inboxId: string, tier?: Tier) {
  const row = await openInbox(a, inboxId, 'memory_approval');
  const item = await load(a, row.memory_item_id);
  if (item.status !== 'proposed') fail('this item is no longer waiting for approval');
  await takeEffect(a, item, tier);
  await resolve(a, row, 'approved');
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.approved', entity: `memory_item:${item.id}`, before: { status: 'proposed', trust_level: item.trust_level }, after: { status: 'current', trust_level: 'verified' }, source: item.source_reference });
}

export async function rejectItem(a: Actor, inboxId: string, reason?: string) {
  const row = await openInbox(a, inboxId, 'memory_approval');
  const item = await load(a, row.memory_item_id);
  await a.dal.update('memory_items', { status: 'rejected' }, { id: item.id });
  await resolve(a, row, reason ? `rejected: ${reason}` : 'rejected');
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.rejected', entity: `memory_item:${item.id}`, before: { status: item.status }, after: { status: 'rejected', reason: reason ?? null }, source: item.source_reference });
}

// An admin picks which of the two conflicting items stands. The other is kept as history.
export async function resolveConflict(a: Actor, inboxId: string, keepId: string, tier?: Tier) {
  const row = await openInbox(a, inboxId, 'conflict');
  const [newer, older] = [await load(a, row.memory_item_id), await load(a, row.other_item_id!)];
  if (keepId !== newer.id && keepId !== older.id) fail('choose one of the two items');
  if (keepId === newer.id) {
    await takeEffect(a, newer, tier, true);
  } else {
    await a.dal.update('memory_items', { status: 'current' }, { id: older.id });
    await a.dal.update('memory_items', { status: 'rejected' }, { id: newer.id });
  }
  await resolve(a, row, `kept ${keepId}`);
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.conflict_resolved', entity: `memory_item:${keepId}`, before: { items: [older.id, newer.id] }, after: { kept: keepId } });
}

// Undo an automatic acceptance: the item is rejected and the item it replaced is current again.
export async function reverseAutoAcceptance(a: Actor, itemId: string) {
  await requireAdmin(a);
  const item = await load(a, itemId);
  if (!item.auto_accepted || item.status !== 'current') fail('this item was not accepted automatically, or is no longer current');
  await a.dal.update('memory_items', { status: 'rejected' }, { id: itemId });
  if (item.supersedes_id) await a.dal.update('memory_items', { status: 'current' }, { id: item.supersedes_id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.auto_acceptance_reversed', entity: `memory_item:${itemId}`, before: { status: 'current' }, after: { status: 'rejected', restored: item.supersedes_id } });
}

// --- Corrections and propagation ----------------------------------------------------------------

// A person marks a current item wrong and gives the right value. The item is superseded, never overwritten.
// An admin's correction takes effect at once (the admin is the approver); anyone else's waits for approval.
export async function correct(
  a: Actor, jev: Jev, itemId: string,
  c: { value: unknown; reason: Reason; note?: string; unit?: string; currency?: string; validFrom?: string; validTo?: string },
) {
  if (!REASONS.includes(c.reason)) fail('choose a reason: wrong value, wrong source, outdated, wrong entity or other');
  const old = await seen(a, itemId);
  if (old.status !== 'current' || old.type === 'document') fail('only a current fact or observation can be corrected');
  if (a.role === 'admin') await requireAdmin(a);
  const eventId = randomUUID();
  await a.dal.insert('correction_events', {
    id: eventId, memory_item_id: old.id, old_value: json(old.value), new_value: json(c.value), reason_code: c.reason, note: c.note ?? null, actor: a.profileId,
  });
  const d = await classifyRisk(a, jev, { type: old.type, entity_key: old.entity_key ?? undefined, field: old.field ?? undefined, value: c.value, unit: c.unit, currency: c.currency });
  const id = randomUUID();
  await a.dal.insert('memory_items', {
    id, type: old.type, entity_key: old.entity_key, field: old.field, value: json(c.value), unit: c.unit ?? old.unit, currency: c.currency ?? old.currency,
    valid_from: c.validFrom ?? day(old.valid_from), valid_to: c.validTo ?? day(old.valid_to), trust_level: 'employee_provided',
    risk_tier: d.ok ? d.label : old.risk_tier, source_reference: `correction:${eventId}`, author: a.profileId, status: 'proposed',
    supersedes_id: old.id, document_id: old.document_id, restricted: old.restricted,
  });
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.corrected', entity: `memory_item:${old.id}`, before: { value: old.value }, after: { value: c.value, reason: c.reason, new_item: id }, source: `correction:${eventId}` });
  const item = await load(a, id);
  if (a.role === 'admin') {
    await takeEffect(a, item);
    return { id, eventId, status: 'current' as const };
  }
  const inboxId = await raise(a, 'memory_approval', id, null, card(`Replace the ${old.field} of ${old.entity_key}? (correction: ${c.reason})`, item, { before: old.value }));
  return { id, eventId, status: 'proposed' as const, inboxId };
}

const SUGGEST = (type: string, sent: boolean) => (type === 'quote' ? 'requote' : sent ? 'resend' : 'no_action');

// Lists every output that used the old item in the Inbox, with a suggested action. Nothing is changed:
// a sent output stays exactly as it was until a person decides.
async function propagate(a: Actor, old: Item, replacement: Item) {
  const uses = await a.dal.find<{ output_type: string; output_id: string; output_sent: boolean }>('memory_usage', { item_id: old.id });
  const outputs = new Map(uses.map((u) => [`${u.output_type}:${u.output_id}`, u]));
  const affected = [...outputs.values()];
  for (const u of affected) {
    await raise(a, 'affected_by_correction', old.id, replacement.id, {
      change: `A ${u.output_type} used the old ${old.field} of ${old.entity_key}. It is now ${JSON.stringify(replacement.value)}.`,
      before: old.value, after: replacement.value, output: { type: u.output_type, id: u.output_id, sent: u.output_sent },
    }, SUGGEST(u.output_type, u.output_sent));
  }
  const ev = replacement.source_reference.startsWith('correction:') ? replacement.source_reference.slice(11) : undefined;
  if (ev) await a.dal.update('correction_events', { affected_outputs: json(affected.map((u) => ({ type: u.output_type, id: u.output_id, sent: u.output_sent }))) }, { id: ev });
  await appendAudit(a.dal, { actor: 'system', action: 'memory.affected_outputs_listed', entity: `memory_item:${old.id}`, after: { replaced_by: replacement.id, outputs: affected.length } });
}

// Decide an "affected by correction" item. Recorded only; acting on the output is the caller's job.
export async function resolveAffected(a: Actor, inboxId: string, action: 'requote' | 'resend' | 'no_action') {
  const row = await openInbox(a, inboxId, 'affected_by_correction');
  await resolve(a, row, action);
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.affected_resolved', entity: `inbox_item:${inboxId}`, after: { action } });
}

// --- Usage -------------------------------------------------------------------------------------

// Session 7 calls this for every agent output. Only current items can be used, so an unapproved
// agent observation is refused. Returns each item's trust label for the output to show.
export async function recordUsage(a: Actor, output: { type: string; id: string }, itemIds: string[]) {
  const items: Item[] = [];
  for (const id of itemIds) {
    const i = await seen(a, id);
    if (i.status !== 'current') fail(`memory item ${id} is ${i.status}, so it cannot be used`);
    items.push(i);
  }
  for (const i of items) {
    await a.dal.insert('memory_usage', { id: randomUUID(), item_id: i.id, output_type: output.type, output_id: output.id, trust_level: i.trust_level });
  }
  await appendAudit(a.dal, { actor: 'system', action: 'memory.used', entity: `${output.type}:${output.id}`, after: { items: itemIds } });
  return items.map((i) => ({ id: i.id, trust_level: i.trust_level, label: TRUST_LABEL[i.trust_level] }));
}

// The sending code calls this once an output has gone out, so a later correction suggests "resend".
export const markOutputSent = (a: Actor, output: { type: string; id: string }) =>
  a.dal.update('memory_usage', { output_sent: true }, { output_type: output.type, output_id: output.id });

// --- Documents ---------------------------------------------------------------------------------

// An admin checks a document against the real thing. Facts added from it afterwards are verified with it (see addItem).
export async function verifyDocument(a: Actor, itemId: string) {
  await requireAdmin(a);
  const doc = await seen(a, itemId);
  if (doc.type !== 'document') fail('only a document can be verified this way');
  if (doc.trust_level === 'verified') fail('this document is already verified');
  await a.dal.update('memory_items', { trust_level: 'verified', approved_by: a.profileId }, { id: doc.id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.document_verified', entity: `memory_item:${doc.id}`, before: { trust_level: doc.trust_level }, after: { trust_level: 'verified' }, source: doc.source_reference });
}

// Any employee can upload. The original is stored once (by hash) and gets a memory item with a risk tier from Jev
// (best effort: a document is not a fact, so no approval is asked for it; facts taken from it are).
export async function uploadDocument(a: Actor, st: Storage, jev: Jev, f: { filename: string; bytes: Buffer; restricted?: boolean }) {
  const ing = await ingest(a, st, f);
  const [have] = await a.dal.find<Item>('memory_items', { type: 'document', document_id: ing.id });
  if (have) return canSee(a, have) ? { id: have.id, documentId: ing.id, duplicate: true } : fail('That file is already in memory.');
  const d = await classifyRisk(a, jev, { type: 'document', field: f.filename });
  const id = randomUUID();
  await a.dal.insert('memory_items', {
    id, type: 'document', field: f.filename, trust_level: 'employee_provided', risk_tier: d.ok ? d.label : null,
    source_reference: `source_document:${ing.id}`, author: a.profileId, status: 'current', document_id: ing.id, restricted: !!f.restricted,
  });
  await appendAudit(a.dal, { actor: a.profileId, action: 'memory.document_added', entity: `memory_item:${id}`, after: { filename: f.filename, restricted: !!f.restricted, risk_tier: d.ok ? d.label : null }, source: `source_document:${ing.id}` });
  return { id, documentId: ing.id, duplicate: false };
}

export const listDocuments = (a: Actor) => listItems(a, { type: 'document' });

// Deletes the document, the facts derived from it, and their corrections. Items the deleted ones had replaced become
// current again. The audit log keeps the record. Allowed for whoever uploaded it and for admins.
// ponytail: no transaction (the DAL has none); wrap in one with the real DB driver.
export async function deleteDocument(a: Actor, st: Storage, documentId: string) {
  const derived = await a.dal.find<Item>('memory_items', { document_id: documentId });
  const doc = derived.find((i) => i.type === 'document');
  if (!doc || !canSee(a, doc)) return fail('no such document');
  if (a.role === 'admin') await requireAdmin(a);
  else if (doc.author !== a.profileId) fail('only the uploader or an admin can delete a document');
  const [src] = await a.dal.find<{ filename: string; file_path: string; content_hash: string }>('source_documents', { id: documentId });
  const gone = new Set(derived.map((i) => i.id));
  for (const i of derived) {
    if (i.supersedes_id && !gone.has(i.supersedes_id) && i.status === 'current') {
      const [p] = await a.dal.find<Item>('memory_items', { id: i.supersedes_id });
      if (p?.status === 'superseded') await a.dal.update('memory_items', { status: 'current' }, { id: p.id });
    }
  }
  for (const i of derived) {
    for (const row of await a.dal.find<InboxRow>('inbox_items', { memory_item_id: i.id, status: 'open' })) await resolve(a, row, 'document deleted');
    await a.dal.delete('correction_events', { memory_item_id: i.id });
  }
  for (const i of derived) await a.dal.delete('memory_items', { id: i.id });
  await a.dal.delete('source_documents', { id: documentId });
  if (src) await rm(join(st.root, src.file_path), { force: true });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'memory.document_deleted', entity: `source_document:${documentId}`,
    before: { filename: src?.filename, content_hash: src?.content_hash, removed_items: [...gone] }, source: `source_document:${documentId}`,
  });
  return { removed: derived.length };
}
