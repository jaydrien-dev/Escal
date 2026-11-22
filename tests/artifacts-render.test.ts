import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from 'vitest';
import { findBrowser } from '../evals/portal/browser.ts';
import { BadSource, renderDiagram, renderDocument } from '../artifacts/render.ts';

// Real files, drawn by a real browser: the formats are what they say they are, the pictures are sharp, a wrong diagram is refused with the reason, and a document keeps its structure. The files go to
// SHOT_DIR (artifact-*.png|pdf|docx) so a person can open them.
const OUT = process.env.SHOT_DIR ?? join(tmpdir(), 'escal-shots');
const FLOW = `flowchart LR
  A[Client writes in] --> B{Known client?}
  B -- yes --> C[Join their chat]
  B -- no --> D[Open a new client]
  C --> E[Team plans the work]
  D --> E
  E --> F[Quote preview]
  F --> G((A person presses Do it))`;
const DOC = `# Weekly review

A short note for the team.

## What happened
- Two quotes were approved
- One supplier did not answer
  - chased on Tuesday

| Item | Price | Note |
|---|---|---|
| item-one | 4.00 USD | on record |
| item-two | 9.50 USD | **ends soon** |

1. Chase the supplier
2. Ask for a new price list

> Nothing here was sent to anyone.

![the intake flow](artifact:ART-2026-0001)
`;

test.skipIf(!findBrowser())('a diagram is drawn as a sharp picture, a page, a Word file and text; a wrong diagram says why', async () => {
  mkdirSync(OUT, { recursive: true });
  const files = await renderDiagram(FLOW, 'How a client comes in', ['png', 'jpeg', 'svg', 'pdf', 'docx', 'md', 'mmd'], 'What happens when a client writes in.');
  const by = Object.fromEntries(files.map((f) => [f.format, f.bytes]));
  expect(Object.keys(by).sort()).toEqual(['docx', 'jpeg', 'md', 'mmd', 'pdf', 'png', 'svg']);
  expect(by.png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  expect(by.png.readUInt32BE(16)).toBeGreaterThan(1000); // drawn at twice the size: sharp when printed or zoomed
  expect(by.jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(by.pdf.subarray(0, 4).toString()).toBe('%PDF');
  expect(by.svg.toString()).toContain('Known client?');
  expect(by.md.toString()).toContain('```mermaid');
  const zip = unzipSync(new Uint8Array(by.docx));
  expect(strFromU8(zip['word/document.xml'])).toContain('How a client comes in');
  expect(Object.keys(zip).some((n) => n.startsWith('word/media/'))).toBe(true); // the picture is inside the Word file
  for (const [k, v] of Object.entries(by)) if (['png', 'jpeg', 'pdf', 'docx'].includes(k)) writeFileSync(join(OUT, `artifact-diagram.${k === 'jpeg' ? 'jpg' : k}`), v);
  await expect(renderDiagram('flowchart LR\n  A --> ', 'Broken', ['png'])).rejects.toThrow(BadSource);
  await expect(renderDiagram('this is not a diagram', 'Broken', ['svg'])).rejects.toThrow(/not valid Mermaid/);
}, 60_000);

test.skipIf(!findBrowser())('a document keeps its headings, lists, tables and picture in Word, PDF, HTML and text, and its own scripts never run', async () => {
  mkdirSync(OUT, { recursive: true });
  const [pic] = await renderDiagram(FLOW, 'How a client comes in', ['png']);
  const files = await renderDocument(`${DOC}\n<script>document.title='RAN'</script>\n<img src="https://example.test/track.png">\n`, 'Weekly review', ['docx', 'pdf', 'md', 'html', 'txt'], new Map([['ART-2026-0001', pic.bytes]]));
  const by = Object.fromEntries(files.map((f) => [f.format, f.bytes]));
  expect(Object.keys(by).sort()).toEqual(['docx', 'html', 'md', 'pdf', 'txt']);
  expect(by.pdf.subarray(0, 4).toString()).toBe('%PDF');
  expect(by.txt.toString()).toContain('Two quotes were approved');
  expect(by.html.toString()).not.toContain('<script>'); expect(by.html.toString()).not.toContain('<img src="https://'); expect(by.html.toString()).toContain('&lt;script&gt;'); // raw HTML is text, never run or fetched
  const zip = unzipSync(new Uint8Array(by.docx)), xml = strFromU8(zip['word/document.xml']);
  for (const word of ['Weekly review', 'What happened', 'chased on Tuesday', 'item-two', 'Chase the supplier', 'Nothing here was sent']) expect(xml, word).toContain(word);
  expect(xml).toContain('<w:tbl>'); // a real table
  expect(Object.keys(zip).some((n) => n.startsWith('word/media/'))).toBe(true); // and the diagram placed in it
  expect(by.md.toString()).toContain('artifact:ART-2026-0001'); // the Markdown keeps the reference
  writeFileSync(join(OUT, 'artifact-document.pdf'), by.pdf); writeFileSync(join(OUT, 'artifact-document.docx'), by.docx);
  const missing = await renderDocument('![x](artifact:ART-2026-0009)', 'T', ['txt']);
  expect(missing[0].bytes.toString()).toContain('ART-2026-0009 is not available'); // a missing picture is said, not hidden
}, 60_000);
