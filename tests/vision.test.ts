import { expect, test } from 'vitest';
import { indexSome } from '../ingestion/chunks.ts';
import { ingest } from '../ingestion/ingest.ts';
import { extractDocument, sourceOf, transcriptLines, type Assist, type AssistRequest, type RawRecord } from '../extraction/extract.ts';
import { fixture, storage } from './fixtures.ts';
import { appDb, org } from './helpers.ts';

// Pictures and PDFs are copied into text first (once, kept with the document). What is read from them is then checked against that copy like any other
// text, they become searchable, a made-up number is rejected, and real personal data is refused. A picture that cannot be copied goes to the model directly.

const COPY = ['Supplier Delta Trading', 'Item | Price | Cur | Unit', 'WIDGET-A | 4.20 | USD | per unit', 'WIDGET-B | 1,250.00 | USD | per kg', 'Valid from 2026-11-01 to 2026-11-30'].join(String.fromCharCode(10));
const rec = (item: string, itemLine: number, value: number, valueLine: number): RawRecord => ({ item: { value: item, location: `line ${itemLine}` }, value: { value, location: `line ${valueLine}` }, currency: { value: 'USD', location: `line ${valueLine}` } });

function assist(over: { transcribe?: Assist['transcribe'] | null; raws?: RawRecord[] } = {}) {
  const log: { transcribed: number; asked: AssistRequest[] } = { transcribed: 0, asked: [] };
  const a: Assist = {
    model: 'stub-vision', promptVersion: 'stub-v1',
    async extract(req) { log.asked.push(req); return over.raws ?? [rec('WIDGET-A', 3, 4.2, 3), rec('WIDGET-B', 4, 1250, 4)]; },
    ...(over.transcribe === null ? {} : { transcribe: over.transcribe ?? (async () => { log.transcribed++; return COPY; }) }),
  };
  return { a, log };
}
async function setup(file = 'screenshot.png') {
  const db = await appDb(); const { actor } = await org(db); const st = storage();
  const doc = await ingest(actor, st, { filename: file, bytes: fixture(file) });
  return { actor, st, id: doc.id };
}

test('a picture is copied into text once, kept with the document, and what is read from it cites lines of that copy', async () => {
  const s = await setup();
  const { a, log } = assist();
  const out = await extractDocument(s.actor, s.st, a, s.id);
  expect(out.status).toBe('extracted');
  expect(out.via).toBe('transcript');
  expect(out.records).toHaveLength(2);
  expect(out.records[1].fields.value).toMatchObject({ value: 1250, source: { location: 'line 4' } });
  const [doc] = await s.actor.dal.find<{ transcript: string }>('source_documents', { id: s.id });
  expect(doc.transcript).toBe(COPY);
  // the second call to the model was text only: the numbered copy, no picture
  expect(log.asked[0]).toMatchObject({ kind: 'text' });
  expect(log.asked[0].bytes).toBeUndefined();
  expect(log.asked[0].text).toContain('3: WIDGET-A | 4.20 | USD | per unit');
  // reading it again does not copy it again
  await extractDocument(s.actor, s.st, a, s.id);
  expect(log.transcribed).toBe(1);
  expect(await s.actor.dal.find('audit_log', { action: 'document.transcribed' })).toHaveLength(1);
});

test('a number the model made up is rejected, because it is not on the line it cites; a line that is not in the copy is rejected too', async () => {
  const s = await setup();
  const { a } = assist({ raws: [rec('WIDGET-A', 3, 4.2, 3), rec('WIDGET-B', 4, 12.5, 4), rec('WIDGET-C', 3, 4.2, 99)] });
  const out = await extractDocument(s.actor, s.st, a, s.id);
  expect(out.records.map((r) => r.fields.item.value)).toEqual(['WIDGET-A']);
  expect(out.rejected.map((r) => r.reason)).toEqual(['value is not at its source location', 'source location for value does not exist']);
});

test('if the picture cannot be copied (no vision model, nothing readable, or a failure) it goes to the model directly, as before', async () => {
  for (const mode of ['none', 'empty', 'fails'] as const) {
    const s = await setup();
    const { a, log } = assist({ transcribe: mode === 'none' ? null : mode === 'empty' ? async () => '  ' : async () => { throw new Error('the model was not reachable'); }, raws: [{ item: { value: 'WIDGET-A', location: 'image' }, value: { value: 4.2, location: 'image' }, currency: { value: 'USD', location: 'image' } }] });
    const out = await extractDocument(s.actor, s.st, a, s.id);
    expect(out.status, mode).toBe('extracted');
    expect(out.via, mode).toBeUndefined();
    expect(log.asked[0], mode).toMatchObject({ kind: 'image' });
    expect(log.asked[0].bytes, mode).toBeInstanceOf(Buffer);
    expect((await s.actor.dal.find<{ transcript: string | null }>('source_documents', { id: s.id }))[0].transcript, mode).toBeNull();
  }
});

test('running out of credit is said plainly and is not hidden by the fallback', async () => {
  const s = await setup();
  const { a } = assist({ transcribe: async () => { throw new Error('model request failed: HTTP 402'); } });
  const out = await extractDocument(s.actor, s.st, a, s.id);
  expect(out.status).toBe('failed');
  expect(out.reason).toContain('HTTP 402');
});

test('a picture whose text holds a real email address is refused: its text is not kept and nothing is read from it', async () => {
  const s = await setup();
  const { a, log } = assist({ transcribe: async () => 'Supplier Delta' + String.fromCharCode(10) + 'Contact: someone@gmail.com' + String.fromCharCode(10) + 'WIDGET-A | 4.20 | USD' });
  const out = await extractDocument(s.actor, s.st, a, s.id);
  expect(out.status).toBe('failed');
  expect(out.reason).toContain('synthetic test data only');
  expect(log.asked).toHaveLength(0);
  expect((await s.actor.dal.find<{ transcript: string | null }>('source_documents', { id: s.id }))[0].transcript).toBeNull();
});

test('the copy makes a picture or PDF searchable and readable by the helpers, and the numbering matches what values cite', async () => {
  const s = await setup('price-sheet.pdf');
  const { a } = assist();
  await extractDocument(s.actor, s.st, a, s.id);
  expect(await indexSome(s.actor, s.st)).toBeGreaterThan(0);
  const chunks = await s.actor.dal.find<{ body: string }>('document_chunks', { document_id: s.id });
  expect(chunks.map((c) => c.body).join(' ')).toContain('WIDGET-B | 1,250.00');
  const [doc] = await s.actor.dal.find<{ type: string; transcript: string }>('source_documents', { id: s.id });
  expect(doc.type).toBe('pdf');
  expect(sourceOf(doc, Buffer.alloc(0)).text).toContain('4: WIDGET-B | 1,250.00 | USD | per kg');
  expect(sourceOf({ type: 'pdf' }, fixture('price-sheet.pdf')).text).toBeUndefined(); // without a copy there is no text, as before
});

test('a model that wraps its copy in code fences, or adds a byte-order mark, still gives clean numbered lines', () => {
  const NL = String.fromCharCode(10);
  expect(transcriptLines('```' + NL + 'A | 1' + NL + 'B | 2' + NL + '```')).toEqual(['A | 1', 'B | 2']);
  expect(transcriptLines('﻿A | 1' + String.fromCharCode(13) + NL + 'B | 2')).toEqual(['A | 1', 'B | 2']);
});
