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
    'mfa_secret', 'mfa_enabled', 'notice_version', 'consented_at',
  ],
  memberships: ['profile_id', 'role'],
  invitations: ['id', 'email', 'role', 'token_hash', 'invited_by', 'expires_at', 'accepted_at'],
  role_offers: ['id', 'profile_id', 'role', 'offered_by', 'expires_at', 'accepted_at'],
  sessions: ['id', 'profile_id', 'mfa_verified', 'last_seen', 'revoked'],
  assignments: ['id', 'profile_id', 'kind', 'ref'],
  organisations: ['id', 'country', 'plan', 'languages', 'settings', 'approval_rules', 'dpa_status'],
  delegations: ['id', 'delegator_id', 'delegate_id', 'expires_at', 'revoked_at'],
  counterparties: ['id', 'type', 'name', 'terms'],
  prices: ['id', 'counterparty_id', 'item', 'value', 'currency', 'unit', 'valid_from', 'valid_to', 'source_reference'],
  price_changes: ['id', 'price_id', 'previous_value', 'new_value', 'detected_at', 'source', 'status'],
  order_confirmations: ['id', 'order_reference', 'quote_reference', 'price_used', 'confirmed_price', 'unit', 'quantity', 'valid_from', 'valid_to', 'status', 'source'],
  quotes: ['id', 'client_id', 'items', 'margin', 'status'],
  glossary_entries: ['id', 'term', 'meaning', 'language', 'origin', 'status', 'proposed_by', 'reviewed_by', 'source_reference'],
  source_documents: ['id', 'type', 'filename', 'parent_id', 'file_path', 'extracted_content', 'content_hash', 'received_at'],
  workflows: ['id', 'name', 'active_version_id', 'approval_mode', 'dry_run'],
  workflow_versions: ['id', 'workflow_id', 'version', 'definition', 'created_by', 'approved_by', 'status'],
  runs: ['id', 'workflow_version_id', 'trigger', 'steps', 'status', 'outputs', 'sandbox', 'dry_run', 'model_calls', 'cost'],
  approvals: [
    'id', 'kind', 'run_id', 'workflow_id', 'workflow_version_id', 'step', 'step_type', 'proposal', 'payload',
    'deadline', 'escalate_to', 'status', 'escalated_at', 'decided_by', 'decision', 'reason', 'edited_after', 'decided_at',
    'via_delegation', 'applied_at', 'created_by', 'model_version', 'prompt_version',
  ],
  auto_approval_rules: ['id', 'workflow_id', 'step_type', 'counterparty_id', 'min_value', 'max_value', 'enabled'],
  strategy_recommendations: ['id', 'evidence', 'recommendation', 'approval_id', 'node_id', 'status'],
  strategy_nodes: ['id', 'kind', 'origin', 'label', 'status', 'workflow_id', 'evidence', 'grounding', 'links', 'draft'],
  chat_messages: ['id', 'role', 'author', 'content', 'label', 'node_id', 'agent', 'thread_id'],
  chat_threads: ['id', 'title', 'agent', 'created_by'],
  research_jobs: ['id', 'topic', 'node_id', 'status', 'summary', 'created_by'],
  observations: ['id', 'workflow_id', 'workflow_version_id', 'issue_type', 'key', 'evidence', 'explanation', 'proposed_fix', 'status'],
  integration_connections: ['id', 'provider', 'scopes', 'secret_hash', 'status'],
  memory_items: [
    'id', 'type', 'entity_key', 'field', 'value', 'unit', 'currency', 'valid_from', 'valid_to', 'trust_level',
    'risk_tier', 'source_reference', 'author', 'status', 'supersedes_id', 'document_id', 'restricted', 'auto_accepted',
    'approved_by', 'training_eligible', 'consent_ref',
  ],
  correction_events: ['id', 'memory_item_id', 'old_value', 'new_value', 'reason_code', 'note', 'actor', 'affected_outputs'],
  memory_usage: ['id', 'item_id', 'output_type', 'output_id', 'trust_level', 'output_sent'],
  inbox_items: [
    'id', 'kind', 'memory_item_id', 'other_item_id', 'detail', 'suggested_action', 'status', 'resolution', 'decided_by', 'decided_at',
  ],
  jev_predictions: ['id', 'kind', 'question', 'state', 'label', 'confidence', 'answer', 'model', 'sdk_version', 'human_label'],
  agent_outputs: [
    'id', 'agent', 'kind', 'content', 'model_version', 'prompt_version', 'workflow_id', 'workflow_version_id', 'approval_id', 'created_by',
  ],
  // dataset_snapshots and model_registry are schema only until Stage C: not reachable from the DAL.
  audit_log: [
    'actor', 'action', 'entity', 'before', 'after', 'source',
    'model_version', 'prompt_version', 'workflow_version',
  ],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;

// Objects and arrays go in as jsonb; dates and primitives pass through.
const param = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);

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

  async insert(table: string, row: Row): Promise<void> {
    const keys = Object.keys(row);
    this.cols(table, keys);
    const vals = keys.map((k) => param(row[k]));
    await this.db.query(
      `INSERT INTO ${table} (tenant_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})`,
      [this.tenantId, ...vals],
    );
  }

  async update(table: string, set: Row, where: Row): Promise<number> {
    const sk = Object.keys(set);
    const wk = Object.keys(where);
    this.cols(table, [...sk, ...wk]);
    if (!sk.length || !wk.length) throw new Error('update needs set and where');
    const r = await this.db.query(
      `UPDATE ${table} SET ${sk.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE tenant_id = $1 AND ${wk
        .map((k, i) => `${k} = $${i + 2 + sk.length}`)
        .join(' AND ')} RETURNING 1`,
      [this.tenantId, ...sk.map((k) => param(set[k])), ...wk.map((k) => where[k])],
    );
    return r.rows.length;
  }

  async delete(table: string, where: Row): Promise<number> {
    const wk = Object.keys(where);
    this.cols(table, wk);
    if (!wk.length) throw new Error('delete needs where');
    const r = await this.db.query(
      `DELETE FROM ${table} WHERE tenant_id = $1 AND ${wk.map((k, i) => `${k} = $${i + 2}`).join(' AND ')} RETURNING 1`,
      [this.tenantId, ...wk.map((k) => where[k])],
    );
    return r.rows.length;
  }
}

// Sign-in starts from an email, before the tenant is known. This is the only
// cross-tenant lookup; it returns ids only.
export async function findLogin(db: Queryable, email: string): Promise<{ tenant_id: string; id: string } | undefined> {
  const r = await db.query<{ tenant_id: string; id: string }>('SELECT tenant_id, id FROM profiles WHERE email = $1', [email]);
  return r.rows[0];
}

// The tenants table is the tenant root, not tenant-scoped.
export async function createTenant(db: Queryable, name: string): Promise<string> {
  const r = await db.query<{ id: string }>('INSERT INTO tenants (name) VALUES ($1) RETURNING id', [name]);
  return r.rows[0].id;
}
