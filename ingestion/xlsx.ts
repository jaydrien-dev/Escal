import { inflateRawSync } from 'node:zlib';

// Reads cell values from an .xlsx (a zip of XML) with no dependency. Returns cells in sheet
// order, each with its address (Sheet1!C4) so it can be cited as a source location.
// ponytail: values only (no formulas, styles, merged cells or dates-as-serials); swap for a
// library if a customer's files need more.
export interface Cell { sheet: string; address: string; value: string }

function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not an xlsx file');
  let p = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unescape = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const texts = (xml: string) => [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => unescape(m[1])).join('');

export function readXlsx(buf: Buffer): Cell[] {
  const files = unzip(buf);
  const xml = (name: string) => files.get(name)?.toString('utf8') ?? '';
  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  const rels = new Map([...xml('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [
    m[0].match(/Id="([^"]*)"/)?.[1] ?? '', m[0].match(/Target="([^"]*)"/)?.[1] ?? '',
  ]));
  const cells: Cell[] = [];
  for (const s of xml('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescape(s[0].match(/name="([^"]*)"/)?.[1] ?? '');
    const target = rels.get(s[0].match(/r:id="([^"]*)"/)?.[1] ?? '') ?? '';
    const sheet = xml(`xl/${target.replace(/^\/?(xl\/)?/, '')}`);
    for (const c of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const address = c[1].match(/r="([^"]*)"/)?.[1] ?? '';
      const t = c[1].match(/t="([^"]*)"/)?.[1];
      const inner = c[2] ?? '';
      const v = inner.match(/<v>([^<]*)<\/v>/)?.[1];
      const value = t === 's' ? shared[Number(v)] : t === 'inlineStr' ? texts(inner) : v !== undefined ? unescape(v) : '';
      if (address && value !== undefined && value !== '') cells.push({ sheet: name, address, value });
    }
  }
  return cells;
}
