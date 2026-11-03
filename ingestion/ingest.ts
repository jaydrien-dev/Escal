import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { refuseRealData } from '../config/stage.ts';
import type { Storage } from '../extraction/extract.ts';
import { parseEml } from './eml.ts';

export type DocType = 'eml' | 'pdf' | 'xlsx' | 'image' | 'text';
export interface Ingested { id: string; type: DocType; duplicate: boolean; attachments: Ingested[]; skipped: string[] }

const starts = (b: Buffer, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

// By extension, then checked against the file's first bytes so a renamed file is not trusted.
export function detectType(filename: string, bytes: Buffer): DocType | null {
  const ext = extname(filename).toLowerCase();
  if (ext === '.eml') return 'eml';
  if (ext === '.txt') return 'text';
  if (ext === '.pdf') return starts(bytes, 0x25, 0x50, 0x44, 0x46) ? 'pdf' : null;
  if (ext === '.xlsx') return starts(bytes, 0x50, 0x4b) ? 'xlsx' : null;
  if (['.png', '.jpg', '.jpeg'].includes(ext)) return starts(bytes, 0x89, 0x50, 0x4e, 0x47) || starts(bytes, 0xff, 0xd8) ? 'image' : null;
  return null;
}

// Stores the original, once per tenant. The same bytes again return the first copy.
export async function ingest(a: Actor, st: Storage, input: { filename: string; bytes: Buffer }, parentId?: string): Promise<Ingested> {
  const type = detectType(input.filename, input.bytes);
  if (!type) throw new AccountError(`unsupported file: ${input.filename}`);
  if (type === 'eml' || type === 'text') refuseRealData(input.bytes.toString('utf8'));
  const hash = createHash('sha256').update(input.bytes).digest('hex');
  const found = async () => (await a.dal.find<{ id: string }>('source_documents', { content_hash: hash }))[0];
  let row = await found();
  let duplicate = true;
  if (!row) {
    const id = randomUUID();
    const file_path = `${a.dal.tenantId}/${hash}${extname(input.filename).toLowerCase()}`;
    await mkdir(dirname(join(st.root, file_path)), { recursive: true });
    await writeFile(join(st.root, file_path), input.bytes);
    try {
      await a.dal.insert('source_documents', {
        id, type, filename: input.filename, parent_id: parentId ?? null, file_path, content_hash: hash,
      });
      row = { id };
      duplicate = false;
    } catch (e) {
      row = await found(); // lost a race to the same bytes: that copy is the one
      if (!row) throw e;
    }
  }
  await appendAudit(a.dal, {
    actor: a.profileId, action: duplicate ? 'document.duplicate_ignored' : 'document.ingested',
    entity: `source_document:${row.id}`, after: { type, filename: input.filename, content_hash: hash }, source: `source_document:${row.id}`,
  });
  const out: Ingested = { id: row.id, type, duplicate, attachments: [], skipped: [] };
  if (type === 'eml' && !duplicate) {
    for (const att of parseEml(input.bytes).attachments) {
      try { out.attachments.push(await ingest(a, st, { filename: att.filename, bytes: att.bytes }, row.id)); }
      catch { out.skipped.push(att.filename); } // unsupported attachment: reported, never dropped silently
    }
  }
  return out;
}

export const ingestText = (a: Actor, st: Storage, text: string) =>
  ingest(a, st, { filename: 'pasted.txt', bytes: Buffer.from(text, 'utf8') });
