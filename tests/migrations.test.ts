import { expect, test } from 'vitest';
import { ingest } from '../ingestion/ingest.ts';
import { addItem, archiveDocument, uploadDocument } from '../memory/memory.ts';
import { migrate } from '../tenancy/migrations.ts';
import { randomUUID } from 'node:crypto';
import { fixture, storage } from './fixtures.ts';
import { allowPrivacy, appDb, asApp, asOwner, org } from './helpers.ts';

const jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }) } });

test('migrations are safe to run again, and bring an older database up to date', async () => {
  const db = await appDb();
  await asOwner(db);
  await migrate(db);
  await migrate(db); // again: nothing changes, nothing fails

  // An older database: the columns and rules this work added are missing, and the app role could still delete.
  await db.exec(`
    ALTER TABLE source_documents DROP COLUMN processing, DROP COLUMN text_hash, DROP COLUMN duplicate_of;
    ALTER TABLE memory_items DROP COLUMN retired_reason;
    ALTER TABLE workflows ADD COLUMN is_main boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX one_main_workflow ON workflows (tenant_id) WHERE is_main;
    ALTER TABLE source_documents DROP CONSTRAINT source_documents_type_check;
    ALTER TABLE source_documents ADD CONSTRAINT source_documents_type_check CHECK (type IN ('eml', 'pdf', 'xlsx', 'image', 'text'));
    ALTER TABLE memory_items DROP CONSTRAINT memory_items_status_check;
    ALTER TABLE memory_items ADD CONSTRAINT memory_items_status_check CHECK (status IN ('proposed', 'current', 'superseded', 'rejected', 'conflict'));
    GRANT DELETE ON memory_items, source_documents TO escal_app;`);
  await migrate(db);
  await asApp(db);

  const { actor: admin } = await org(db);
  const st = storage();
  expect(await ingest(admin, st, { filename: 'x.docx', bytes: Buffer.from('word') })).toMatchObject({ type: 'opaque' });
  const up = await uploadDocument(admin, st, jev, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  await addItem(admin, jev, { type: 'fact', entityKey: 'a', field: 'note', value: 1, documentId: up.documentId, sourceReference: 'source_document:t#1' });
  expect((await archiveDocument(admin, up.documentId)).archived).toBeGreaterThan(0);
  await expect(db.query('DELETE FROM memory_items')).rejects.toThrow();
  await expect(db.query('DELETE FROM source_documents')).rejects.toThrow();
  const old = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'workflows' AND column_name = 'is_main'");
  expect(old.rows).toEqual([]); // the single main workflow is gone from an older database too
});

test('a restart re-runs every old migration, so rows of a newer kind (chat state and summary rows) must not break an old CHECK', async () => {
  const db = await appDb(), { actor: a } = await org(db);
  for (const label of ['state', 'summary']) await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: label === 'state' ? 'thinking' : 'x', label, agent: 'admin', thread_id: randomUUID() });
  await asOwner(db);
  await migrate(db); // a start with such rows already in the database
});
