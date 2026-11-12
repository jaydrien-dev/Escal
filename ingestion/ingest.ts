import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { refuseRealData } from '../config/stage.ts';
import type { Storage } from '../extraction/extract.ts';
import { parseEml } from './eml.ts';
import { indexDocument } from './chunks.ts';

// 'opaque' is anything we cannot read yet. It is stored like the rest, never refused.
export type DocType = 'eml' | 'pdf' | 'xlsx' | 'image' | 'text' | 'opaque';
// duplicate: the same bytes as a document we hold. nearDuplicateOf: other bytes, same words (a re-forward): kept and linked, not read again.
export interface Ingested { id: string; type: DocType; duplicate: boolean; nearDuplicateOf?: string; attachments: Ingested[]; skipped: string[] }

const starts = (b: Buffer, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

// By extension, then checked against the file's first bytes so a renamed file is not trusted:
// one that does not match is kept as opaque, never read as the type it claims.
export function detectType(filename: string, bytes: Buffer): DocType {
  const ext = extname(filename).toLowerCase();
  if (ext === '.eml') return 'eml';
  if (ext === '.txt' || ext === '.vtt' || ext === '.srt' || ext === '.csv') return 'text'; // text, the captions a meeting tool exports, and a spreadsheet saved as CSV
  if (ext === '.pdf' && starts(bytes, 0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (ext === '.xlsx' && starts(bytes, 0x50, 0x4b)) return 'xlsx';
  if (['.png', '.jpg', '.jpeg'].includes(ext) && (starts(bytes, 0x89, 0x50, 0x4e, 0x47) || starts(bytes, 0xff, 0xd8))) return 'image';
  return 'opaque';
}

// What a person would call "the same message": the words only, lower case, quoted reply lines and spacing removed.
// ponytail: exact match on those words. A footer or a changed line makes it a different document; use a similarity hash if that proves common.
function wordsHash(type: DocType, bytes: Buffer): string | null {
  if (type !== 'text' && type !== 'eml') return null;
  const raw = type === 'eml' ? parseEml(bytes).text : bytes.toString('utf8');
  const words = raw.split('\n').filter((l) => !l.trimStart().startsWith('>')).join(' ').toLowerCase().replace(/\s+/g, ' ').trim();
  return words.length < 20 ? null : createHash('sha256').update(words).digest('hex');
}

// Stores the original, once per tenant. The same bytes again return the first copy.
export async function ingest(a: Actor, st: Storage, input: { filename: string; bytes: Buffer }, parentId?: string): Promise<Ingested> {
  const type = detectType(input.filename, input.bytes);
  if (type === 'eml' || type === 'text') refuseRealData(input.bytes.toString('utf8'));
  const hash = createHash('sha256').update(input.bytes).digest('hex');
  const found = async () => (await a.dal.find<{ id: string }>('source_documents', { content_hash: hash }))[0];
  let row = await found();
  let duplicate = true, nearDuplicateOf: string | undefined;
  if (!row) {
    const id = randomUUID();
    const file_path = `${a.dal.tenantId}/${hash}${type === 'opaque' ? '.bin' : extname(input.filename).toLowerCase()}`;
    await mkdir(dirname(join(st.root, file_path)), { recursive: true });
    await writeFile(join(st.root, file_path), input.bytes);
    const text_hash = wordsHash(type, input.bytes);
    nearDuplicateOf = text_hash ? (await a.dal.find<{ id: string; duplicate_of: string | null }>('source_documents', { text_hash })).map((d) => d.duplicate_of ?? d.id)[0] : undefined;
    try {
      await a.dal.insert('source_documents', {
        id, type, filename: input.filename, parent_id: parentId ?? null, file_path, content_hash: hash,
        processing: type === 'opaque' ? 'unreadable' : nearDuplicateOf ? 'duplicate' : 'stored', text_hash, duplicate_of: nearDuplicateOf ?? null,
      });
      row = { id };
      duplicate = false;
    } catch (e) {
      row = await found(); // lost a race to the same bytes: that copy is the one
      if (!row) throw e;
    }
  }
  await appendAudit(a.dal, {
    actor: a.profileId, action: duplicate ? 'document.duplicate_ignored' : nearDuplicateOf ? 'document.near_duplicate' : 'document.ingested',
    entity: `source_document:${row.id}`, after: { type, filename: input.filename, content_hash: hash, duplicate_of: nearDuplicateOf ?? null }, source: `source_document:${row.id}`,
  });
  const out: Ingested = { id: row.id, type, duplicate, nearDuplicateOf, attachments: [], skipped: [] };
  if (!duplicate && type !== 'opaque') await indexDocument(a, st, { id: row.id, type, file_path: `${a.dal.tenantId}/${hash}${extname(input.filename).toLowerCase()}` });
  if (type === 'eml' && !duplicate) { // attachments are stored even when the email is a near-duplicate: the bytes are what counts
    for (const att of parseEml(input.bytes).attachments) {
      try { out.attachments.push(await ingest(a, st, { filename: att.filename, bytes: att.bytes }, row.id)); }
      catch { out.skipped.push(att.filename); } // unsupported attachment: reported, never dropped silently
    }
  }
  return out;
}

export const ingestText = (a: Actor, st: Storage, text: string) =>
  ingest(a, st, { filename: 'pasted.txt', bytes: Buffer.from(text, 'utf8') });
