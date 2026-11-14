import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { listItems } from '../memory/memory.ts';

// The business owns its data (founder; spec: portable, exportable). One file an admin can take away: everything the business put in or the
// platform recorded for it, as plain JSON. Left out on purpose: sign-in details, connection secrets, invite and one-tap link tokens, and the
// original uploaded files (the text read from them is in). Memory that a privacy rule keeps out is not there, as everywhere else.
// ponytail: JSON only, held in memory. A zip with the original files and streaming come when a business is big enough to need them.
const TABLES = [
  'counterparties', 'prices', 'price_changes', 'order_confirmations', 'quotes', 'correction_events', 'glossary_entries',
  'workflows', 'workflow_versions', 'runs', 'approvals', 'agent_outputs', 'workflow_tasks', 'strategy_nodes', 'strategy_recommendations',
  'chat_threads', 'client_access', 'session_jobs', 'client_payments', 'chat_messages', 'chat_summaries', 'meeting_actions', 'loop_alerts', 'loop_runs', 'supplier_orders', 'filing_codes', 'repeat_rules', 'goals', 'portals', 'portal_runs', 'portal_recipes', 'form_requests', 'snoozes', 'agent_tasks', 'privacy_rules', 'web_sites', 'audit_log',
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
