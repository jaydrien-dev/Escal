import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { complete, modelName, readJson } from '../agents/llm.ts';
import { parseEml } from '../ingestion/eml.ts';
import { readXlsx } from '../ingestion/xlsx.ts';
import { activeGlossary } from './glossary.ts';

export const PROMPT_VERSION = 'extract-v1';

export type Target = 'prices' | 'order';
// Required fields per target. Everything else is optional but still needs a source if present.
export const REQUIRED: Record<Target, string[]> = {
  prices: ['item', 'value', 'currency'],
  order: ['order_reference', 'item', 'confirmed_price', 'currency'],
};
const OPTIONAL: Record<Target, string[]> = {
  prices: ['counterparty', 'unit', 'valid_from', 'valid_to'],
  order: ['quote_reference', 'counterparty', 'unit', 'quantity', 'valid_from', 'valid_to', 'payment_terms', 'delivery_terms'],
};

// What the assist hands back: a value and where it saw it. Nothing else is trusted.
export type RawRecord = Record<string, { value?: unknown; location?: unknown }>;

export interface AssistRequest {
  target: Target;
  documentId: string;
  kind: string;
  text?: string; // eml / text / xlsx: one numbered line per row
  bytes?: Buffer; // pdf / image
  mediaType?: string;
  glossary: { term: string; meaning: string }[];
}
export interface Assist { model: string; promptVersion: string; extract(req: AssistRequest): Promise<RawRecord[]> }

// A stored field always carries its source. Confidence is 'pending' until Jev scores it (scoreExtraction).
export type Confidence = 'pending' | { score: number; reason: string };
export interface Field { value: string | number; source: { document_id: string; location: string }; confidence: Confidence }
export interface ExtractedRecord { fields: Record<string, Field> }
export interface Extraction {
  status: 'extracted' | 'failed';
  target: Target;
  model: string;
  records: ExtractedRecord[];
  rejected: { reason: string; raw: unknown }[];
  reason?: string; // when failed
}

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const hasText = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const NUMERIC = ['value', 'confirmed_price', 'quantity'];
const IDENTIFIERS = ['order_reference', 'quote_reference'];

// Where a cited location can point, per document. Text kinds know their lines; xlsx knows its cells.
export interface Source { kind: string; lines?: string[]; cells?: Map<string, string> }

function checkLocation(src: Source, location: string): string | null {
  if (src.lines) {
    const n = location.match(/^line (\d+)$/)?.[1];
    return n && Number(n) >= 1 && Number(n) <= src.lines.length ? (src.lines[Number(n) - 1] ?? null) : null;
  }
  if (src.cells) return src.cells.get(location) ?? null;
  if (src.kind === 'pdf') return /^page [1-9]\d*(, line [1-9]\d*)?$/.test(location) ? '' : null;
  return /^image(, line [1-9]\d*)?$/.test(location) ? '' : null; // screenshots and photos
}

// Numbers and ids must appear where the assist says it saw them (text and xlsx only; pdf and
// image content is not available to us as text).
function appearsIn(field: string, value: unknown, seen: string): boolean {
  if (NUMERIC.includes(field)) {
    const nums = (seen.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((s) => Number(s.replace(/,/g, '')));
    return nums.includes(Number(value));
  }
  return seen.includes(String(value));
}

// A value with no source reference is rejected here, before it is stored anywhere.
export function validateRecord(documentId: string, target: Target, raw: RawRecord, src: Source): ExtractedRecord | string {
  const fields: Record<string, Field> = {};
  const allowed = [...REQUIRED[target], ...OPTIONAL[target]];
  for (const name of Object.keys(raw)) if (!allowed.includes(name)) return `unknown field ${name}`;
  for (const name of REQUIRED[target]) if (!raw[name] || raw[name].value == null) return `missing ${name}`;
  for (const [name, f] of Object.entries(raw)) {
    if (f.value == null) continue;
    if (!hasText(f.location)) return `no source reference for ${name}`;
    if (!hasText(f.value) && !isNum(f.value)) return `bad value for ${name}`;
    const seen = checkLocation(src, f.location as string);
    if (seen === null) return `source location for ${name} does not exist`;
    if (src.lines || src.cells) {
      if ((NUMERIC.includes(name) || IDENTIFIERS.includes(name)) && !appearsIn(name, f.value, seen)) return `${name} is not at its source location`;
    }
    fields[name] = { value: f.value as string | number, source: { document_id: documentId, location: f.location as string }, confidence: 'pending' };
  }
  for (const name of NUMERIC) if (fields[name] && !isNum(fields[name].value)) return `${name} must be a number`;
  for (const name of ['valid_from', 'valid_to']) {
    if (fields[name] && !/^\d{4}-\d{2}-\d{2}$/.test(String(fields[name].value))) return `${name} must be a date as YYYY-MM-DD`;
  }
  if (fields.currency && !/^[A-Z]{3}$/.test(String(fields.currency.value))) return 'currency must be a 3-letter code';
  return { fields };
}

interface Doc { id: string; type: string; file_path: string; filename: string | null }

// Lines the assist can cite, and the same lines we later use to check what it cited.
export function sourceOf(doc: Pick<Doc, 'type'>, bytes: Buffer): { src: Source; text?: string; mediaType?: string } {
  if (doc.type === 'text') {
    const lines = bytes.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    return { src: { kind: 'text', lines }, text: number(lines) };
  }
  if (doc.type === 'eml') {
    const e = parseEml(bytes);
    const lines = [`From: ${e.from}`, `Subject: ${e.subject}`, `Date: ${e.date}`, '', ...e.text.split('\n')];
    return { src: { kind: 'eml', lines }, text: number(lines) };
  }
  if (doc.type === 'xlsx') {
    const cells = new Map(readXlsx(bytes).map((c) => [`${c.sheet}!${c.address}`, c.value]));
    return { src: { kind: 'xlsx', cells }, text: [...cells].map(([a, v]) => `${a}: ${v}`).join('\n') };
  }
  return { src: { kind: doc.type }, mediaType: doc.type === 'pdf' ? 'application/pdf' : bytes[0] === 0xff ? 'image/jpeg' : 'image/png' };
}
const number = (lines: string[]) => lines.map((l, i) => `${i + 1}: ${l}`).join('\n');

export interface Storage { root: string }

// Extract from one stored document. A failed extraction is kept as such, with the reason, so it
// can go to a human with its source (spec 8.3). Nothing here writes to prices or any live record.
export async function extractDocument(a: Actor, st: Storage, assist: Assist, documentId: string, target: Target = 'prices'): Promise<Extraction> {
  const [doc] = await a.dal.find<Doc>('source_documents', { id: documentId });
  if (!doc) throw new AccountError('no such document');
  // Kept, not read: there is no reader for it yet, and its state stays "unreadable" so a later reader can pick it up.
  if (doc.type === 'opaque') return { status: 'failed', target, model: assist.model, records: [], rejected: [], reason: 'No reader for this kind of file yet. The original is kept.' };
  const bytes = await readFile(join(st.root, doc.file_path));
  const { src, text, mediaType } = sourceOf(doc, bytes);
  const glossary = await activeGlossary(a.dal);
  const out: Extraction = { status: 'extracted', target, model: assist.model, records: [], rejected: [] };
  try {
    const raws = await assist.extract({
      target, documentId, kind: doc.type, text, mediaType, glossary,
      bytes: doc.type === 'pdf' || doc.type === 'image' ? bytes : undefined,
    });
    for (const raw of raws) {
      const r = validateRecord(documentId, target, raw, src);
      if (typeof r === 'string') out.rejected.push({ reason: r, raw });
      else out.records.push(r);
    }
  } catch (e) {
    out.status = 'failed';
    out.reason = e instanceof Error ? e.message : String(e);
  }
  await a.dal.update('source_documents', { extracted_content: out, processing: out.status === 'failed' ? 'failed' : 'extracted' }, { id: documentId });
  await appendAudit(a.dal, {
    actor: a.profileId, action: out.status === 'failed' ? 'document.extraction_failed' : 'document.extracted',
    entity: `source_document:${documentId}`,
    after: { target, records: out.records.length, rejected: out.rejected.length, reason: out.reason },
    source: `source_document:${documentId}`, model_version: assist.model, prompt_version: assist.promptVersion,
  });
  return out;
}

const PROMPT = (r: AssistRequest) => `Extract ${r.target === 'prices' ? 'price records' : 'the order confirmation'} from the document.
Reply with JSON only: an array of records. Each record maps a field name to {"value": ..., "location": ...}.
Fields (unit is what the value is per, as written, for example "per unit" or "per hour"): ${[...REQUIRED[r.target], ...OPTIONAL[r.target]].join(', ')}. Dates as YYYY-MM-DD. Numbers as JSON numbers, currency as a 3-letter code.
"location" says where you saw the value: "line N" for numbered text, a cell address like "Sheet1!C4" for spreadsheets, "page N" or "page N, line M" for a PDF, "image" for a picture.
Leave out any field you cannot find. Never guess a value. Never include a value without a location.
Tenant glossary (local terms): ${JSON.stringify(r.glossary)}
${r.text ? `Document:\n${r.text}` : ''}`;

// The real assist: the OpenRouter model named in LLM_MODEL (see agents/llm.ts). A PDF goes as a file, a picture as an image, so a
// document that is only a picture needs a model that can see. Run the evals on the model before trusting it.
// ponytail: not exercised against the live API in this build (needs a key and fixtures only); tests use a stub.
export function llmAssist(): Assist {
  return {
    get model() { return modelName(); }, promptVersion: PROMPT_VERSION,
    async extract(req) {
      const raw = await complete({ user: PROMPT(req), maxTokens: 8192, strict: true, media: req.bytes ? { kind: req.kind === 'pdf' ? 'pdf' : 'image', bytes: req.bytes, mediaType: req.mediaType } : undefined });
      const records = readJson(raw);
      if (!Array.isArray(records)) throw new Error('extraction assist returned no records');
      return records as RawRecord[];
    },
  };
}
