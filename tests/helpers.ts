import { PGlite } from '@electric-sql/pglite';
import { SCHEMA } from '../tenancy/schema.ts';

// In-process Postgres. Runs as the application role, like production.
export async function appDb() {
  const db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec('SET ROLE escal_app');
  return db;
}
export const asOwner = (db: PGlite) => db.exec('RESET ROLE');
export const asApp = (db: PGlite) => db.exec('SET ROLE escal_app');
