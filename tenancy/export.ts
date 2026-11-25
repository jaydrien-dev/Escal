import { randomUUID } from 'node:crypto';
import { columnsOf } from './dal.ts';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { listItems } from '../memory/memory.ts';

// The business owns its data (founder; spec: portable, exportable). One file an admin can take away: everything the business put in or the
// platform recorded for it, as plain JSON. Left out on purpose: sign-in details, connection secrets, invite and one-tap link tokens, and the
// original uploaded files (the text read from them is in). Memory that a privacy rule keeps out is not there, as everywhere else.
// ponytail: JSON only, held in memory. A zip with the original files and streaming come when a business is big enough to need them.
const TABLES = [
  'counterparties', 'prices', 'price_changes', 'order_confirmations', 'quotes', 'correction_events', 'glossary_entries',
  'approvals', 'agent_outputs', 'strategy_nodes', 'strategy_recommendations',
  'chat_threads', 'client_access', 'session_jobs', 'client_payments', 'chat_messages', 'chat_summaries', 'meeting_actions', 'loop_alerts', 'artifacts', 'loop_runs', 'supplier_orders', 'filing_codes', 'repeat_rules', 'goals', 'deadlines', 'requirements', 'requirement_flags', 'errands', 'lessons', 'objectives', 'moves', 'owner_links', 'money_records', 'portals', 'portal_runs', 'portal_recipes', 'form_requests', 'local_jobs', 'snoozes', 'agent_tasks', 'privacy_rules', 'web_sites', 'audit_log',
];

export async function exportAll(a: Actor, now = new Date()): Promise<{ filename: string; json: string }> {
  await requireAdmin(a); // an admin, with two-step sign-in
  const tables: Record<string, unknown[]> = { memory_items: await listItems(a, {}, 'all') };
  for (const t of TABLES) tables[t] = await a.dal.find(t);
  tables.source_documents = (await a.dal.find<Record<string, unknown>>('source_documents')).map((d) => ({ ...d, file_path: undefined }));
  const org = await getOrganisation(a);
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  await appendAudit(a.dal, { actor: a.profileId, action: 'export.created', entity: `tenant:${a.dal.tenantId}`, after: { counts } }); // what left, by count only
  return { filename: `export-${now.toISOString().slice(0, 10)}.json`, json: JSON.stringify({ exported_at: now.toISOString(), organisation: org?.name ?? null, note: 'Original uploaded files are not included; the text read from them is.', tables }, null, 2) };
}

// Restore (Session 29): an export read back into a NEW, empty business, by an admin of that business. Every id is made new (the old business
// may still exist, and ids are unique across the system), and the references between records follow, because one pass replaces each old id
// everywhere it appears, including inside text such as "counterparty:<id>". Left out on purpose: people and their access, connections to
// outside sites and their runs, queued jobs, the audit history (it stays with the business it happened in) and uploaded documents (the files
// are not in an export). Memory comes back without its link to a document. Dates the platform sets itself (created_at) start again from now.
// ponytail: not one transaction. A failure part-way leaves a part-filled business: restore into a fresh one.
const NOT_RESTORED = new Set(['client_access', 'owner_links', 'portals', 'portal_runs', 'portal_recipes', 'form_requests', 'local_jobs', 'agent_tasks', 'audit_log']);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export async function restoreAll(a: Actor, raw: string): Promise<Record<string, number>> {
  await requireAdmin(a);
  const bad = (m: string): never => { throw new AccountError(m); };
  for (const t of ['counterparties', 'prices', 'memory_items', 'quotes']) if ((await a.dal.find(t)).length) bad('This business already has records. Restore into a new, empty business.');
  let file: { tables?: Record<string, Record<string, unknown>[]> };
  try { file = JSON.parse(raw); } catch { return bad('That is not an export file.'); }
  if (!file?.tables || typeof file.tables !== 'object' || !file.tables.memory_items) bad('That is not an export file.');
  const ids = new Map<string, string>();
  const text = JSON.stringify(file.tables).replace(UUID, (id) => ids.get(id) ?? (ids.set(id, randomUUID()), ids.get(id)!));
  const tables = JSON.parse(text) as Record<string, Record<string, unknown>[]>;
  const done: Record<string, number> = {};
  for (const t of ['memory_items', ...TABLES.filter((x) => x !== 'audit_log')]) {
    const cols = columnsOf(t);
    if (!cols || NOT_RESTORED.has(t) || !Array.isArray(tables[t])) continue;
    let rows = tables[t].map((r) => {
      const o = Object.fromEntries(Object.entries(r).filter(([k, v]) => cols.includes(k) && v !== undefined));
      if (t === 'memory_items') o.document_id = null;
      if (t === 'glossary_entries') o.reviewed_by = null;
      return o;
    });
    // a record that replaces another goes in after it
    for (const placed = new Set<unknown>(); rows.length;) {
      const ready = rows.filter((r) => !r.supersedes_id || placed.has(r.supersedes_id) || !rows.some((x) => x.id === r.supersedes_id));
      if (!ready.length) bad('The export is damaged: records that replace each other in a circle.');
      for (const r of ready) { await a.dal.insert(t, r); placed.add(r.id); }
      done[t] = (done[t] ?? 0) + ready.length;
      rows = rows.filter((r) => !ready.includes(r));
    }
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'restore.done', entity: `tenant:${a.dal.tenantId}`, after: { counts: done } });
  return done;
}
