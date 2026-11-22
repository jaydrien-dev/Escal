import pg from 'pg';
import type { Queryable } from '../tenancy/dal.ts';

// A real Postgres (POSTGRES_URL), so more than one process can use the same data: the web server and `npm run worker` (Session 26).
// The app connects as the restricted role escal_app. Creating the tables and the first sign-up need the owner: POSTGRES_ADMIN_URL (used only at start-up).
// The start-up code written for the built-in database says `RESET ROLE` (become the owner) and `SET ROLE escal_app`; here those two statements switch
// between the two connections, so that code is unchanged. ponytail: the switch is global, which is fine because it only happens before the server listens.
export interface Db extends Queryable { exec(sql: string): Promise<unknown>; close(): Promise<void> }
export function openPostgres(appUrl: string, adminUrl?: string): Db {
  const app = new pg.Pool({ connectionString: appUrl, max: 10 });
  const admin = adminUrl && adminUrl !== appUrl ? new pg.Pool({ connectionString: adminUrl, max: 2 }) : app;
  let use = app;
  const run = async (sql: string, params?: unknown[]) => (await use.query(sql, params as unknown[] | undefined)).rows;
  return {
    async query<T>(sql: string, params?: unknown[]) { return { rows: (await run(sql, params)) as T[] }; },
    async exec(sql: string) {
      if (/^\s*RESET ROLE\s*;?\s*$/i.test(sql)) { use = admin; return; }
      if (/^\s*SET ROLE escal_app\s*;?\s*$/i.test(sql)) { use = app; return; }
      return use.query(sql);
    },
    async close() { await app.end(); if (admin !== app) await admin.end(); },
  };
}
