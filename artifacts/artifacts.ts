import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { fileOutput } from '../agents/filing.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Storage } from '../extraction/extract.ts';
import { BadSource, DIAGRAM_FORMATS, DOCUMENT_FORMATS, MIME, NoBrowser, renderDiagram, renderDocument, type DiagramFormat, type DocumentFormat, type Rendered } from './render.ts';

// What the helpers make (founder, 16 Nov 2026): diagrams and documents, kept as their source (Mermaid or Markdown) and as files in the formats asked for, each with its filing code (ART-2026-0001) so it can be
// found, opened, downloaded, put into a document, and referred to in a later job. Nothing is overwritten or deleted: a changed version is a new artifact. Files live under the business's own folder, like every upload.
export interface ArtifactFile { format: string; path: string; bytes: number }
export interface ArtifactRow { id: string; kind: 'diagram' | 'document'; title: string; summary: string | null; source_lang: 'mermaid' | 'markdown'; source: string; files: ArtifactFile[]; note: string | null; made_by: string; thread_id: string | null; task_id: string | null; created_at: Date | string }
export interface Made { id: string; code: string | null; title: string; files: string[]; note: string | null }
interface By { madeBy: string; threadId?: string | null; taskId?: string | null }

const ext = (f: string) => (f === 'jpeg' ? 'jpg' : f);
const MAX_SOURCE = 60_000;

async function keep(a: Actor, st: Storage, o: By & { kind: ArtifactRow['kind']; title: string; summary?: string; lang: ArtifactRow['source_lang']; source: string; rendered: Rendered[]; note: string | null }): Promise<Made> {
  const id = randomUUID(), files: ArtifactFile[] = [];
  for (const r of o.rendered) {
    const path = join(a.dal.tenantId, 'artifacts', `${id}.${ext(r.format)}`);
    await mkdir(dirname(join(st.root, path)), { recursive: true });
    await writeFile(join(st.root, path), r.bytes);
    files.push({ format: r.format, path, bytes: r.bytes.length });
  }
  await a.dal.insert('artifacts', { id, kind: o.kind, title: o.title, summary: o.summary || null, source_lang: o.lang, source: o.source, files, note: o.note, made_by: o.madeBy, thread_id: o.threadId ?? null, task_id: o.taskId ?? null });
  const code = await fileOutput(a, { kind: 'artifact', ref: `artifact:${id}`, title: o.title, folder: 'Artifacts' }).catch(() => null);
  await appendAudit(a.dal, { actor: o.madeBy, action: 'artifact.made', entity: `artifact:${id}`, after: { kind: o.kind, formats: files.map((f) => f.format), code } });
  return { id, code, title: o.title, files: files.map((f) => f.format), note: o.note };
}

// Pictures and PDFs need a browser; text forms never do. Without one, the text forms are still kept and the note says what could not be made.
async function render<F extends string>(want: readonly F[], textual: readonly string[], make: (f: readonly F[]) => Promise<Rendered[]>): Promise<{ rendered: Rendered[]; note: string | null }> {
  try { return { rendered: await make(want), note: null }; }
  catch (e) {
    if (!(e instanceof NoBrowser)) throw e;
    const text = want.filter((f) => textual.includes(f));
    return { rendered: text.length ? await make(text) : [], note: `${e.message} Kept: ${text.join(', ') || 'the source only'}.` };
  }
}
const clean = (title: string) => title.trim().replace(/\s+/g, ' ').slice(0, 120);
const pick = <F extends string>(asked: unknown, all: readonly F[], fallback: readonly F[]): F[] => { const f = (Array.isArray(asked) ? asked : []).map((x) => String(x).toLowerCase().replace('jpg', 'jpeg')).filter((x): x is F => (all as readonly string[]).includes(x)); return f.length ? [...new Set(f)] : [...fallback]; };

export async function makeDiagram(a: Actor, st: Storage, o: By & { title: string; mermaid: string; formats?: unknown; summary?: string }): Promise<Made> {
  const title = clean(o.title), source = o.mermaid.trim();
  if (!title) throw new AccountError('Give the diagram a title.');
  if (!source || source.length > MAX_SOURCE) throw new AccountError('Write the diagram as Mermaid text (not empty, and not huge).');
  const want = pick<DiagramFormat>(o.formats, DIAGRAM_FORMATS, ['png', 'svg', 'pdf']);
  const { rendered, note } = await render(want, ['md', 'mmd'], (f) => renderDiagram(source, title, f, o.summary ?? ''));
  return keep(a, st, { ...o, kind: 'diagram', title, lang: 'mermaid', source, rendered, note });
}

const CODE = /artifact:([A-Z]+-\d{4}-\d{4})/g;
/** The picture of an earlier diagram (by its code), for placing in a document. */
export async function pictureOf(a: Actor, st: Storage, code: string): Promise<Buffer | undefined> {
  const [f] = await a.dal.find<{ ref: string }>('filing_codes', { code });
  const [x] = f?.ref.startsWith('artifact:') ? await a.dal.find<ArtifactRow>('artifacts', { id: f.ref.slice(9) }) : [];
  const png = x?.files.find((p) => p.format === 'png');
  return png ? readFile(join(st.root, png.path)).catch(() => undefined) : undefined;
}

export async function makeDocument(a: Actor, st: Storage, o: By & { title: string; markdown: string; formats?: unknown; summary?: string }): Promise<Made> {
  const title = clean(o.title), source = o.markdown.trim();
  if (!title) throw new AccountError('Give the document a title.');
  if (!source || source.length > MAX_SOURCE) throw new AccountError('Write the document as Markdown text (not empty, and not huge).');
  const pics = new Map<string, Buffer>();
  for (const m of source.matchAll(CODE)) { const p = await pictureOf(a, st, m[1]); if (p) pics.set(m[1], p); }
  const want = pick<DocumentFormat>(o.formats, DOCUMENT_FORMATS, ['docx', 'pdf', 'md']);
  const { rendered, note } = await render(want, ['md', 'html', 'txt', 'docx'], (f) => renderDocument(source, title, f, pics));
  return keep(a, st, { ...o, kind: 'document', title, lang: 'markdown', source, rendered, note });
}

export async function listArtifacts(a: Actor): Promise<ArtifactRow[]> {
  return (await a.dal.find<ArtifactRow>('artifacts')).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));
}
/** One artifact by its id or its filing code. */
export async function getArtifact(a: Actor, idOrCode: string): Promise<(ArtifactRow & { code: string | null }) | undefined> {
  const codes = await a.dal.find<{ code: string; ref: string }>('filing_codes', { kind: 'artifact' });
  const byCode = codes.find((c) => c.code.toLowerCase() === idOrCode.trim().toLowerCase());
  const id = byCode ? byCode.ref.slice(9) : idOrCode.trim();
  if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
  const [x] = await a.dal.find<ArtifactRow>('artifacts', { id });
  return x && { ...x, code: codes.find((c) => c.ref === `artifact:${x.id}`)?.code ?? null };
}
export async function artifactFile(a: Actor, st: Storage, id: string, format: string): Promise<{ name: string; bytes: Buffer; type: string } | undefined> {
  const x = await getArtifact(a, id), f = x?.files.find((p) => p.format === format);
  if (!x || !f) return undefined;
  const bytes = await readFile(join(st.root, f.path)).catch(() => undefined);
  return bytes && { name: `${x.code ?? 'artifact'} ${x.title}.${ext(f.format)}`.replace(/[^\w.\- ]+/g, '_'), bytes, type: MIME[f.format] ?? 'application/octet-stream' };
}
export { BadSource };
