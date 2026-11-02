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
  audit_log: [
    'actor', 'action', 'entity', 'before', 'after', 'source',
    'model_version', 'prompt_version', 'workflow_version',
  ],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;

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
    const vals = keys.map((k) => (row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k]));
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
      [this.tenantId, ...sk.map((k) => set[k]), ...wk.map((k) => where[k])],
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
