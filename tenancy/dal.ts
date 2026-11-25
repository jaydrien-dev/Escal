// The one data-access layer. Every query goes through here and carries tenant_id.
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

// Tenant-scoped tables and their columns (besides tenant_id). Identifiers are
// whitelisted, so only values are ever parameters.
const TABLES: Record<string, string[]> = {
  feature_flags: ['flag', 'enabled'],
  profiles: [
    'id', 'name', 'email', 'phone', 'language', 'status', 'password_hash',
    'mfa_secret', 'mfa_enabled', 'notice_version', 'consented_at', 'contact_email',
  ],
  memberships: ['profile_id', 'role'],
  join_requests: ['id', 'profile_id', 'from_tenant_id', 'name', 'email', 'status', 'decided_at', 'decided_by'],
  invitations: ['id', 'email', 'role', 'token_hash', 'invited_by', 'expires_at', 'accepted_at'],
  role_offers: ['id', 'profile_id', 'role', 'offered_by', 'expires_at', 'accepted_at'],
  sessions: ['id', 'profile_id', 'mfa_verified', 'last_seen', 'revoked'],
  assignments: ['id', 'profile_id', 'kind', 'ref'],
  organisations: ['id', 'country', 'plan', 'languages', 'settings', 'approval_rules', 'dpa_status'],
  delegations: ['id', 'delegator_id', 'delegate_id', 'expires_at', 'revoked_at'],
  counterparties: ['id', 'type', 'name', 'terms', 'stage', 'email'],
  jobs: ['id', 'counterparty_id', 'reference', 'title', 'stage', 'status', 'opened_at', 'closed_at'],
  job_links: ['id', 'job_id', 'kind', 'ref', 'source'],
  client_payments: ['id', 'counterparty_id', 'amount', 'currency', 'note', 'status', 'marked_by', 'checked_by', 'checked_at'],
  session_jobs: ['id', 'thread_id', 'title', 'status', 'created_by', 'done_by', 'done_at'],
  client_access: ['id', 'counterparty_id', 'profile_id', 'granted_by', 'revoked_at'],
  prices: ['id', 'counterparty_id', 'item', 'value', 'currency', 'unit', 'valid_from', 'valid_to', 'source_reference', 'confirmed_at'],
  price_changes: ['id', 'price_id', 'previous_value', 'new_value', 'detected_at', 'source', 'status'],
  order_confirmations: ['id', 'order_reference', 'quote_reference', 'price_used', 'confirmed_price', 'unit', 'quantity', 'valid_from', 'valid_to', 'status', 'source'],
  quotes: ['id', 'client_id', 'items', 'margin', 'status'],
  glossary_entries: ['id', 'term', 'meaning', 'language', 'origin', 'status', 'proposed_by', 'reviewed_by', 'source_reference'],
  source_documents: ['id', 'type', 'filename', 'parent_id', 'file_path', 'extracted_content', 'processing', 'text_hash', 'duplicate_of', 'content_hash', 'received_at', 'transcript'],
  approvals: [
    'id', 'kind', 'step', 'proposal', 'payload',
    'deadline', 'escalate_to', 'status', 'escalated_at', 'decided_by', 'decision', 'reason', 'edited_after', 'decided_at',
    'via_delegation', 'applied_at', 'created_by', 'model_version', 'prompt_version',
  ],
  strategy_recommendations: ['id', 'evidence', 'recommendation', 'approval_id', 'node_id', 'status'],
  strategy_nodes: ['id', 'kind', 'origin', 'label', 'status', 'evidence', 'grounding', 'links', 'draft'],
  chat_messages: ['id', 'role', 'author', 'content', 'label', 'node_id', 'agent', 'thread_id', 'approval_id'],
  goals: ['id', 'kind', 'target', 'active', 'created_by', 'created_at'],
  deadlines: ['id', 'title', 'kind', 'due_on', 'owed_to', 'amount_minor', 'currency', 'source', 'status', 'decided_by', 'decided_at', 'note', 'created_by'],
  requirements: ['id', 'country', 'topic', 'what', 'source_url', 'read_on', 'not_known', 'status', 'decided_by', 'decided_at', 'note', 'created_by'],
  requirement_flags: ['id', 'requirement_id', 'item', 'why', 'created_by'],
  errands: ['id', 'country', 'title', 'why', 'steps', 'not_known', 'status', 'created_by'],
  owner_links: ['id', 'profile_id', 'other_tenant_id', 'other_profile_id'],
  lessons: ['id', 'tried', 'result', 'advice', 'origin', 'created_by'],
  objectives: ['id', 'title', 'due_on', 'status', 'created_by'],
  moves: ['id', 'objective_id', 'task_id', 'client_id', 'what', 'why', 'window_days', 'result', 'said_by', 'said', 'decided_at'],
  money_records: ['id', 'kind', 'amount_minor', 'currency', 'occurred_on', 'party', 'note', 'source', 'ext_id', 'created_by'],
  portals: ['id', 'connection_id', 'name', 'url', 'username', 'extra_origins', 'status', 'created_by', 'created_at'],
  portal_runs: ['id', 'portal_id', 'kind', 'recipe_id', 'goal', 'requested_by', 'task_id', 'thread_id', 'status', 'how', 'answer', 'steps', 'document_ids', 'blocked', 'model_calls', 'sandbox_seconds', 'error', 'created_at', 'finished_at'],
  portal_recipes: ['id', 'portal_id', 'name', 'goal', 'steps', 'files_expected', 'params', 'status', 'source_run_id', 'approved_by', 'approved_at', 'runs', 'failures', 'last_ok_at', 'created_at'],
  snoozes: ['id', 'kind', 'ref_id', 'until', 'created_by', 'created_at'],
  filing_codes: ['id', 'kind', 'year', 'seq', 'code', 'ref', 'title', 'folder', 'filed_by'],
  repeat_rules: ['id', 'client_id', 'every_days', 'month_day', 'next_on', 'status', 'created_by', 'created_at'],
  connector_keys: ['id', 'key_hash', 'created_by', 'created_at', 'revoked_at', 'last_seen_at'],
  local_jobs: ['id', 'kind', 'agent', 'folder', 'brief', 'minutes', 'status', 'summary', 'change', 'counts', 'created_by', 'finished_at'],
  briefing_items: ['id', 'thread_id', 'agent', 'question', 'answer', 'status', 'closed', 'created_at'],
  form_requests: ['id', 'run_id', 'thread_id', 'title', 'spec', 'status', 'answered_by', 'answered_at', 'created_at'],
  supplier_orders: ['id', 'client_id', 'quote_id', 'supplier_id', 'items', 'total', 'currency', 'status', 'approval_id', 'created_at', 'approved_at', 'paid_at', 'paid_by'],
  loop_runs: ['id', 'seq', 'loop', 'status', 'steps', 'found', 'raised', 'error', 'started_at', 'ended_at'],
  artifacts: ['id', 'kind', 'title', 'summary', 'source_lang', 'source', 'files', 'note', 'made_by', 'thread_id', 'task_id'],
  loop_alerts: ['id', 'loop', 'agent', 'key', 'summary', 'reason', 'source', 'link', 'draft', 'lane', 'urgent', 'status', 'snooze_until', 'raised_at', 'resolved_at', 'resolved_by', 'bumped_at', 'times'],
  meeting_actions: ['id', 'thread_id', 'document_id', 'task', 'owner_said', 'owner_profile_id', 'due_said', 'due_on', 'source_lines', 'status', 'created_at', 'done_at', 'done_by'],
  document_chunks: ['id', 'document_id', 'seq', 'first_line', 'body'],
  chat_summaries: ['id', 'thread_id', 'upto_seq', 'content', 'tokens_before', 'tokens_after', 'auto', 'calls', 'created_at'],
  chat_threads: ['id', 'title', 'agent', 'client_id', 'created_by', 'deleted_at'],
  agent_tasks: ['id', 'thread_id', 'agent', 'goal', 'parent_id', 'status', 'context', 'transcript', 'result', 'turns', 'model_calls', 'tools_used', 'plan', 'node_id', 'priority', 'worker', 'attempts', 'not_before', 'heartbeat_at', 'started_at', 'created_by', 'finished_at'],
  research_jobs: ['id', 'topic', 'node_id', 'status', 'summary', 'created_by'],
  integration_connections: ['id', 'provider', 'scopes', 'secret_hash', 'status'],
  connection_secrets: ['connection_id', 'ciphertext', 'updated_at'],
  mailboxes: ['connection_id', 'auth', 'host', 'port', 'username', 'folders', 'cursors', 'last_pull_at', 'last_error', 'sent_folders'],
  mail_messages: ['id', 'connection_id', 'provider', 'folder', 'uid', 'message_id', 'document_id', 'sender', 'thread_key', 'sent_at'],
  oauth_states: ['state_hash', 'profile_id', 'provider', 'username', 'verifier', 'purpose', 'created_at', 'used_at'],
  workplace_accounts: ['connection_id', 'auth', 'username', 'files', 'calendars', 'cursors', 'last_sync_at', 'last_error'],
  workplace_files: ['id', 'connection_id', 'provider', 'file_id', 'revision', 'name', 'document_id', 'read_at'],
  workplace_events: ['connection_id', 'event_id', 'version', 'memory_item_id'],
  memory_items: [
    'id', 'type', 'entity_key', 'field', 'value', 'unit', 'currency', 'valid_from', 'valid_to', 'trust_level',
    'risk_tier', 'source_reference', 'author', 'status', 'supersedes_id', 'document_id', 'restricted', 'auto_accepted',
    'approved_by', 'retired_reason', 'training_eligible', 'consent_ref', 'thread_id',
  ],
  correction_events: ['id', 'memory_item_id', 'old_value', 'new_value', 'reason_code', 'note', 'actor', 'affected_outputs'],
  memory_usage: ['id', 'item_id', 'output_type', 'output_id', 'trust_level', 'output_sent'],
  privacy_rules: ['id', 'rule', 'active', 'created_by', 'created_at'],
  web_sites: ['id', 'host', 'active', 'needs_person', 'added_by', 'last_read_at', 'last_error', 'created_at'],
  digest_links: ['id', 'token_hash', 'profile_id', 'action', 'target_id', 'expires_at', 'used_at', 'created_at'],
  inbox_items: [
    'id', 'kind', 'memory_item_id', 'ref_id', 'other_item_id', 'detail', 'suggested_action', 'status', 'resolution', 'decided_by', 'decided_at',
  ],
  jev_predictions: ['id', 'kind', 'question', 'state', 'label', 'confidence', 'answer', 'model', 'sdk_version', 'human_label'],
  agent_outputs: [
    'id', 'agent', 'kind', 'content', 'model_version', 'prompt_version', 'approval_id', 'created_by',
  ],
  // dataset_snapshots and model_registry are schema only until Stage C: not reachable from the DAL.
  audit_log: [
    'actor', 'action', 'entity', 'before', 'after', 'source',
    'model_version', 'prompt_version', 'workflow_version',
  ],
};
export const columnsOf = (table: string): string[] | undefined => TABLES[table];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;

// Objects and arrays go in as jsonb; dates and primitives pass through.
const param = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);

// Anything that wants to know a table changed (the live updates of the web server) subscribes here. It is told the tenant and the table, never the row,
// and a listener that throws never stops a write.
type WriteListener = (tenantId: string, table: string) => void;
const writeListeners = new Set<WriteListener>();
export const onWrite = (f: WriteListener) => { writeListeners.add(f); return () => { writeListeners.delete(f); }; };
const wrote = (tenantId: string, table: string) => { for (const f of writeListeners) { try { f(tenantId, table); } catch { /* never stops a write */ } } };

export class TenantDal {
  constructor(readonly db: Queryable, readonly tenantId: string) {
    if (!UUID.test(tenantId)) throw new Error('tenant_id required');
  }

  private cols(table: string, keys: string[]): void {
    const allowed = TABLES[table];
    if (!allowed) throw new Error(`unknown table ${table}`);
    for (const k of keys) if (!allowed.includes(k)) throw new Error(`unknown column ${table}.${k}`);
  }

  async find<T = Row>(table: string, where: Row = {}): Promise<T[]> {
    const keys = Object.keys(where);
    this.cols(table, keys);
    const conds = ['tenant_id = $1', ...keys.map((k, i) => `${k} = $${i + 2}`)];
    const r = await this.db.query<T>(
      `SELECT * FROM ${table} WHERE ${conds.join(' AND ')} ORDER BY ${table === 'audit_log' ? 'id' : '1'}`,
      [this.tenantId, ...keys.map((k) => where[k])],
    );
    return r.rows;
  }

  // How often each of these actions was recorded since a time. For the "while you were away" lines.
  async countActions(actions: string[], since: Date): Promise<Record<string, number>> {
    const r = await this.db.query<{ action: string; n: string }>(
      'SELECT action, count(*) AS n FROM audit_log WHERE tenant_id = $1 AND at > $2 AND action = ANY($3) GROUP BY action', [this.tenantId, since.toISOString(), actions]);
    return Object.fromEntries(r.rows.map((x) => [x.action, Number(x.n)]));
  }

  async insert(table: string, row: Row): Promise<void> {
    const keys = Object.keys(row);
    this.cols(table, keys);
    const vals = keys.map((k) => param(row[k]));
    await this.db.query(
      `INSERT INTO ${table} (tenant_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})`,
      [this.tenantId, ...vals],
    );
    wrote(this.tenantId, table);
  }

  // Ranked full-text search. `terms` are plain lower-case words (already cleaned by agents/retrieval.ts); they are joined with OR and every
  // one is quoted, so nothing in them can be read as search syntax. The tenant is always in the query.
  private query(terms: string[]): string { return terms.map((t) => `'${t.replace(/[^a-z0-9_-]/g, '')}'`).filter((t) => t.length > 2).join(' | '); }
  async searchChunks(terms: string[], limit = 10): Promise<{ document_id: string; seq: number; first_line: number; body: string; rank: number }[]> {
    const q = this.query(terms);
    if (!q) return [];
    const r = await this.db.query<{ document_id: string; seq: number; first_line: number; body: string; rank: number }>(
      "SELECT document_id, seq, first_line, body, ts_rank_cd(tsv, query) AS rank FROM document_chunks, to_tsquery('simple', $2) query WHERE tenant_id = $1 AND tsv @@ query ORDER BY rank DESC, seq LIMIT $3", [this.tenantId, q, limit]);
    return r.rows;
  }
  async searchMemoryIds(terms: string[], limit = 30): Promise<{ id: string; rank: number }[]> {
    const q = this.query(terms);
    if (!q) return [];
    const r = await this.db.query<{ id: string; rank: number }>(
      "SELECT id, ts_rank_cd(v, query) AS rank FROM (SELECT id, to_tsvector('simple', coalesce(entity_key, '') || ' ' || coalesce(field, '') || ' ' || coalesce(value::text, '')) AS v FROM memory_items WHERE tenant_id = $1 AND status = 'current') m, to_tsquery('simple', $2) query WHERE v @@ query ORDER BY rank DESC LIMIT $3", [this.tenantId, q, limit]);
    return r.rows;
  }
  // Stored documents that have text to search but no pieces yet (older ones, or ones whose indexing was interrupted).
  async unindexedDocuments(limit = 5): Promise<{ id: string; type: string; file_path: string; filename: string | null; transcript: string | null }[]> {
    const r = await this.db.query<{ id: string; type: string; file_path: string; filename: string | null; transcript: string | null }>(
      "SELECT id, type, file_path, filename, transcript FROM source_documents d WHERE tenant_id = $1 AND (type IN ('text', 'eml', 'xlsx') OR (type IN ('pdf', 'image') AND transcript IS NOT NULL)) AND processing <> 'duplicate' AND NOT EXISTS (SELECT 1 FROM document_chunks c WHERE c.tenant_id = d.tenant_id AND c.document_id = d.id) ORDER BY received_at DESC LIMIT $2", [this.tenantId, limit]);
    return r.rows;
  }

  // The chat list in one query: for each chat, when it last changed and which helpers took part (not every message of every chat).
  async threadActivity(): Promise<{ thread_id: string; last: Date; agents: string[] }[]> {
    const r = await this.db.query<{ thread_id: string; last: Date; agents: string[] | null }>(
      'SELECT thread_id, max(created_at) AS last, array_agg(DISTINCT agent) FILTER (WHERE agent IS NOT NULL) AS agents FROM chat_messages WHERE tenant_id = $1 AND thread_id IS NOT NULL GROUP BY thread_id', [this.tenantId]);
    return r.rows.map((x) => ({ thread_id: x.thread_id, last: x.last, agents: x.agents ?? [] }));
  }

  async update(table: string, set: Row, where: Row): Promise<number> {
    const sk = Object.keys(set);
    const wk = Object.keys(where);
    this.cols(table, [...sk, ...wk]);
    if (!sk.length || !wk.length) throw new Error('update needs set and where');
    // A null in `where` means IS NULL, so "set it only if it is not set yet" is one atomic statement.
    const vals = wk.filter((k) => where[k] !== null);
    const r = await this.db.query(
      `UPDATE ${table} SET ${sk.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE tenant_id = $1 AND ${wk
        .map((k) => (where[k] === null ? `${k} IS NULL` : `${k} = $${vals.indexOf(k) + 2 + sk.length}`))
        .join(' AND ')} RETURNING 1`,
      [this.tenantId, ...sk.map((k) => param(set[k])), ...vals.map((k) => where[k])],
    );
    if (r.rows.length) wrote(this.tenantId, table);
    return r.rows.length;
  }
}

// Sign-in starts from an email, before the tenant is known. This is the only
// cross-tenant lookup; it returns ids only.
export async function findLogin(db: Queryable, email: string): Promise<{ tenant_id: string; id: string } | undefined> {
  const r = await db.query<{ tenant_id: string; id: string }>('SELECT tenant_id, id FROM profiles WHERE email = $1', [email]);
  return r.rows[0];
}

// The scheduled mailbox pull starts from this list (the tenants table is the tenant root, not tenant-scoped).
export async function listTenantIds(db: Queryable): Promise<string[]> {
  return (await db.query<{ id: string }>('SELECT id FROM tenants')).rows.map((r) => r.id);
}

// The tenants table is the tenant root, not tenant-scoped.
export async function createTenant(db: Queryable, name: string, personal = false): Promise<string> {
  const r = await db.query<{ id: string }>('INSERT INTO tenants (name, personal) VALUES ($1, $2) RETURNING id', [name, personal]);
  return r.rows[0].id;
}

// Organisation roots, read and set by id or by join code (17 Nov 2026). Like findLogin these start from something other than a tenant, so they live here and return only what the caller needs.
export interface TenantInfo { id: string; name: string; join_code: string | null; personal: boolean }
export async function tenantInfo(db: Queryable, id: string): Promise<TenantInfo | undefined> {
  return (await db.query<TenantInfo>('SELECT id, name, join_code, personal FROM tenants WHERE id = $1', [id])).rows[0];
}
export async function tenantByCode(db: Queryable, code: string): Promise<{ id: string } | undefined> {
  return (await db.query<{ id: string }>('SELECT id FROM tenants WHERE join_code = $1 AND NOT personal', [code])).rows[0];
}
export async function setTenant(db: Queryable, id: string, patch: { name?: string; join_code?: string; personal?: boolean }): Promise<void> {
  const keys = (['name', 'join_code', 'personal'] as const).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  await db.query(`UPDATE tenants SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => patch[k])]);
}
// The asker's side of a join request: their own latest ones, wherever they were sent.
export async function requestsBy(db: Queryable, profileId: string): Promise<{ id: string; tenant_id: string; status: string }[]> {
  return (await db.query<{ id: string; tenant_id: string; status: string }>('SELECT id, tenant_id, status FROM join_requests WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 5', [profileId])).rows;
}
