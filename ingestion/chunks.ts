import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';

// A searchable copy of a document's text, in pieces of about CHUNK_CHARS (founder, 11 Nov 2026: helpers find the right passage instead of being handed
// twenty facts). Lines keep their numbers, so a passage can be cited as "lines 14-19". Best effort: a document that cannot be read is simply not
// searchable, it never fails the upload.
const CHUNK_CHARS = 700;
const MAX_CHUNKS = 400; // one document; a larger one is searchable in its first part (ponytail: raise it, or window the rest, if a long document needs it)

export function chunkLines(lines: string[]): { first: number; body: string }[] {
  const out: { first: number; body: string }[] = [];
  let cur: string[] = [], first = 1, size = 0;
  lines.forEach((l, i) => {
    const row = l.trim();
    if (!row) return;
    if (size + row.length > CHUNK_CHARS && cur.length) { out.push({ first, body: cur.join('\n') }); cur = []; size = 0; }
    if (!cur.length) first = i + 1;
    cur.push(row.slice(0, CHUNK_CHARS)); size += row.length + 1;
  });
  if (cur.length) out.push({ first, body: cur.join('\n') });
  return out.slice(0, MAX_CHUNKS);
}

export async function indexDocument(a: Actor, st: Storage, doc: { id: string; type: string; file_path: string; transcript?: string | null }): Promise<number> {
  if (!['text', 'eml', 'xlsx'].includes(doc.type) && !doc.transcript) return 0; // a picture or PDF is searchable once it has been copied into text
  try {
    if ((await a.dal.find('document_chunks', { document_id: doc.id })).length) return 0;
    const src = sourceOf(doc, await readFile(join(st.root, doc.file_path))).src;
    const lines = src.kind === 'xlsx' ? [...(src.cells ?? [])].map(([k, v]) => `${k}: ${v}`) : src.lines ?? [];
    let n = 0;
    for (const [seq, c] of chunkLines(lines).entries()) { await a.dal.insert('document_chunks', { id: randomUUID(), document_id: doc.id, seq, first_line: c.first, body: c.body }); n++; }
    return n;
  } catch { return 0; }
}

// Index a few older documents that have no pieces yet. Called when a helper searches, so the first search after an upgrade does a little of the work.
export async function indexSome(a: Actor, st: Storage, limit = 5): Promise<number> {
  let n = 0;
  for (const d of await a.dal.unindexedDocuments(limit)) n += await indexDocument(a, st, d);
  return n;
}
