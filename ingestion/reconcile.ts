import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Storage } from '../extraction/extract.ts';

// The "nothing was lost" check: every document row must still have its original, byte for byte.
// Run it on a schedule; anything it lists is an alert, because the original is the one copy we promised to keep.
// ponytail: reads whole files one at a time. Hash as a stream and page through the rows when an organisation holds thousands.
export async function reconcile(a: Actor, st: Storage): Promise<{ checked: number; missing: string[]; corrupt: string[] }> {
  const docs = await a.dal.find<{ id: string; file_path: string; content_hash: string }>('source_documents');
  const missing: string[] = [], corrupt: string[] = [];
  for (const d of docs) {
    let bytes: Buffer;
    try { bytes = await readFile(join(st.root, d.file_path)); } catch { missing.push(d.id); continue; }
    if (createHash('sha256').update(bytes).digest('hex') !== d.content_hash) corrupt.push(d.id);
  }
  await appendAudit(a.dal, {
    actor: 'system', action: missing.length || corrupt.length ? 'ingestion.reconcile_problem' : 'ingestion.reconciled', entity: 'source_documents',
    after: { checked: docs.length, missing, corrupt },
  });
  return { checked: docs.length, missing, corrupt };
}
