// Builds the two PDF documents of the vision test set. Run (after make.ps1): node fixtures/labelled/vision/pdfs.ts
// Everything here is invented. One PDF has real text over two pages; the other is only a picture (a scan), so a reader that needs text finds none.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NL = String.fromCharCode(10);

function build(objs: (string | Buffer)[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4' + NL + '%' + String.fromCharCode(0xe2, 0xe3) + NL, 'latin1')];
  const at: number[] = [];
  let len = parts[0].length;
  objs.forEach((o, i) => {
    at.push(len);
    const buf = Buffer.concat([Buffer.from(`${i + 1} 0 obj${NL}`, 'latin1'), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from(`${NL}endobj${NL}`, 'latin1')]);
    parts.push(buf); len += buf.length;
  });
  const xref = `xref${NL}0 ${objs.length + 1}${NL}0000000000 65535 f ${NL}${at.map((n) => `${String(n).padStart(10, '0')} 00000 n ${NL}`).join('')}`;
  parts.push(Buffer.from(xref + `trailer${NL}<< /Size ${objs.length + 1} /Root 1 0 R >>${NL}startxref${NL}${len}${NL}%%EOF${NL}`, 'latin1'));
  return Buffer.concat(parts);
}

// 1. A text PDF: two pages of a price list. The second page has its own validity.
const pages = [
  ['Supplier Juliet Packaging - Price list (page 1 of 2)', '', 'PACK-S    1.20 USD    per box', 'PACK-M    1.85 USD    per box', 'PACK-L    2.60 USD    per box', '', 'Valid from 2026-11-01 to 2026-12-31'],
  ['Supplier Juliet Packaging - Price list (page 2 of 2)', '', 'TAPE-48    0.95 USD    per roll', 'TAPE-72    1.40 USD    per roll', 'LABEL-A4    7.30 USD    per pack', '', 'Prices on this page are valid from 2026-11-15 to 2026-12-15'],
];
const objs: (string | Buffer)[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`];
pages.forEach((lines, i) => {
  const content = `BT /F1 13 Tf 50 740 Td 20 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`;
  objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> >>`);
  objs.push(`<< /Length ${content.length} >>${NL}stream${NL}${content}${NL}endstream`);
});
objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
writeFileSync(join(here, 'pricelist-2page.pdf'), build(objs));

const rec = (item: string, value: number, unit: string, from: string, to: string) => ({
  counterparty: { value: 'Supplier Juliet Packaging', location: 'page 1, line 1' }, item: { value: item, location: 'page 1' }, value: { value, location: 'page 1' }, currency: { value: 'USD', location: 'page 1' },
  unit: { value: unit, location: 'page 1' }, valid_from: { value: from, location: 'page 1' }, valid_to: { value: to, location: 'page 1' },
});
writeFileSync(join(here, 'pricelist-2page.pdf.expected.json'), JSON.stringify([
  rec('PACK-S', 1.2, 'per box', '2026-11-01', '2026-12-31'), rec('PACK-M', 1.85, 'per box', '2026-11-01', '2026-12-31'), rec('PACK-L', 2.6, 'per box', '2026-11-01', '2026-12-31'),
  rec('TAPE-48', 0.95, 'per roll', '2026-11-15', '2026-12-15'), rec('TAPE-72', 1.4, 'per roll', '2026-11-15', '2026-12-15'), rec('LABEL-A4', 7.3, 'per pack', '2026-11-15', '2026-12-15'),
], null, 2));

// 2. An image-only PDF: the scan from make.ps1 inside a page. No text layer at all.
const jpg = readFileSync(join(here, 'scan-source.jpg'));
const width = jpg.readUInt16BE(jpg.indexOf(Buffer.from([0xff, 0xc0])) + 7), height = jpg.readUInt16BE(jpg.indexOf(Buffer.from([0xff, 0xc0])) + 5);
const w = 540, h = Math.round((w * height) / width);
const draw = `q ${w} 0 0 ${h} 36 ${792 - 60 - h} cm /Im0 Do Q`;
writeFileSync(join(here, 'scan.pdf'), build([
  '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>',
  `<< /Length ${draw.length} >>${NL}stream${NL}${draw}${NL}endstream`,
  Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>${NL}stream${NL}`, 'latin1'), jpg, Buffer.from(`${NL}endstream`, 'latin1')]),
]));
writeFileSync(join(here, 'scan.pdf.expected.json'), readFileSync(join(here, 'scan-source.jpg.expected.json')));
console.log('done');
