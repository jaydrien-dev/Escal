import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AlignmentType, BorderStyle, Document, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { marked, type Token, type Tokens } from 'marked';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import { findBrowser } from '../evals/portal/browser.ts';

// Making diagrams and documents (founder, 16 Nov 2026). A diagram is written as Mermaid and drawn by the same headless Chrome the helpers use, in the app's own colours, as a picture (png, jpeg, svg), a page (pdf),
// a Word file (docx), or text (md, mmd). A document is written as Markdown and turned into Word, PDF, HTML or text. Nothing here reaches the network: the page that draws is not allowed to fetch anything, and a
// document's scripts cannot run. Without a browser on the machine, only the text forms can be made, and the caller is told so plainly.
export class NoBrowser extends Error { constructor() { super('There is no browser on this machine to draw with, so pictures and PDFs cannot be made here. Set BROWSER_PATH, or install Chrome.'); } }
export class BadSource extends Error {}

export const DIAGRAM_FORMATS = ['png', 'jpeg', 'svg', 'pdf', 'docx', 'md', 'mmd'] as const;
export const DOCUMENT_FORMATS = ['docx', 'pdf', 'md', 'html', 'txt'] as const;
export type DiagramFormat = (typeof DIAGRAM_FORMATS)[number];
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];
export const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', svg: 'image/svg+xml', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8', mmd: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8' };
export interface Rendered { format: string; bytes: Buffer }

// The colours come from the design tokens, never written here again.
const TOKENS = (() => { try { return (JSON.parse(readFileSync(fileURLToPath(new URL('../design/tokens.json', import.meta.url)), 'utf8')) as { color: { tokens: { name: string; value: string }[] } }).color.tokens; } catch { return []; } })();
const tok = (name: string, fallback: string) => TOKENS.find((t) => t.name === name)?.value ?? fallback;
const C = { page: tok('surface-0', 'white'), soft: tok('surface-100', 'white'), line: tok('border-control', 'gray'), faint: tok('border-subtle', 'silver'), ink: tok('ink', 'black'), body: tok('body', 'black'), brand: tok('brand', 'blue') };
const FONT = 'Inter, "Segoe UI", "Helvetica Neue", Arial, "Liberation Sans", sans-serif';
const MERMAID = fileURLToPath(new URL('../node_modules/mermaid/dist/mermaid.min.js', import.meta.url));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// Raw HTML in a document is shown as text, never run or fetched: whatever a helper (or a page it read) wrote, the page cannot be changed by it.
marked.use({ renderer: { html: ({ text }: { text: string }) => esc(text) } });

export const canRender = () => !!findBrowser();

// One page in a browser that cannot reach the network. `scripts` lets Mermaid run (diagrams); a document's own scripts never do.
async function inPage<T>(scripts: boolean, scale: number, f: (page: import('playwright-core').Page) => Promise<T>): Promise<T> {
  const exe = findBrowser();
  if (!exe) throw new NoBrowser();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: process.env.BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] /* in a container: no user sandbox is available to a non-root user, and /dev/shm is small */ });
    const context: BrowserContext = await browser.newContext({ javaScriptEnabled: scripts, deviceScaleFactor: scale, viewport: { width: 1600, height: 1200 } });
    await context.route('**/*', (r) => (/^(data|about|blob):/.test(r.request().url()) ? r.continue() : r.abort())); // nothing is fetched, ever
    return await f(await context.newPage());
  } finally { await browser?.close(); }
}

// --- Diagrams ------------------------------------------------------------------------------------------------------------------------------------------
async function drawMermaid(source: string): Promise<string> {
  const out = await inPage(true, 1, async (page) => {
    await page.setContent('<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="d"></div>');
    await page.addScriptTag({ path: MERMAID });
    return page.evaluate(async ({ src, c, font }) => {
      const m = (globalThis as unknown as { mermaid: { initialize(o: object): void; render(id: string, s: string): Promise<{ svg: string }> } }).mermaid;
      m.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'base', fontFamily: font, flowchart: { useMaxWidth: false, htmlLabels: true, curve: 'basis', nodeSpacing: 40, rankSpacing: 50 }, sequence: { useMaxWidth: false }, gantt: { useMaxWidth: false },
        themeVariables: { fontFamily: font, fontSize: '15px', background: c.page, primaryColor: c.soft, primaryBorderColor: c.brand, primaryTextColor: c.ink, secondaryColor: c.page, secondaryBorderColor: c.line, secondaryTextColor: c.ink, tertiaryColor: c.soft, tertiaryBorderColor: c.faint, tertiaryTextColor: c.ink,
          lineColor: c.body, textColor: c.ink, mainBkg: c.soft, nodeBorder: c.brand, clusterBkg: c.page, clusterBorder: c.faint, edgeLabelBackground: c.page, noteBkgColor: c.soft, noteBorderColor: c.line, noteTextColor: c.ink, actorBkg: c.soft, actorBorder: c.brand, actorTextColor: c.ink, signalColor: c.body } });
      try { return { svg: (await m.render('g1', src)).svg }; } catch (e) { return { error: String((e as Error).message ?? e).slice(0, 400) }; }
    }, { src: source, c: C, font: FONT });
  });
  if ('error' in out) throw new BadSource(`The diagram source is not valid Mermaid: ${out.error}`);
  return out.svg;
}

// The svg with an explicit size, so it can be a file of its own and a page of its own.
function sized(svg: string): { svg: string; w: number; h: number } {
  const vb = svg.match(/viewBox="([\d.\-]+) ([\d.\-]+) ([\d.]+) ([\d.]+)"/);
  const w = Math.ceil(Number(vb?.[3] ?? 800)), h = Math.ceil(Number(vb?.[4] ?? 600));
  const open = svg.replace(/<svg([^>]*)>/, (_m, attrs: string) => `<svg${attrs.replace(/\s(width|height|style)="[^"]*"/g, '')} width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:${C.page}">`);
  return { svg: open, w, h };
}
const pngSize = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

export async function renderDiagram(source: string, title: string, formats: readonly DiagramFormat[], summary = ''): Promise<Rendered[]> {
  const want = new Set(formats), out: Rendered[] = [];
  if (want.has('mmd')) out.push({ format: 'mmd', bytes: Buffer.from(`${source.trim()}\n`) });
  if (want.has('md')) out.push({ format: 'md', bytes: Buffer.from(`# ${title}\n\n${summary ? `${summary}\n\n` : ''}\`\`\`mermaid\n${source.trim()}\n\`\`\`\n`) });
  if (![...want].some((f) => ['png', 'jpeg', 'svg', 'pdf', 'docx'].includes(f))) return out;
  const { svg, w, h } = sized(await drawMermaid(source)); // fails with NoBrowser or BadSource, said plainly
  if (want.has('svg')) out.push({ format: 'svg', bytes: Buffer.from(svg) });
  const needPage = ['png', 'jpeg', 'pdf', 'docx'].some((f) => want.has(f as DiagramFormat));
  if (!needPage) return out;
  const html = `<!doctype html><meta charset="utf-8"><style>@page{margin:0}body{margin:0;background:${C.page};font-family:${FONT}}#w{display:inline-block;padding:32px;background:${C.page}}.t{font-size:22px;font-weight:600;color:${C.ink};margin:0 0 20px}svg{display:block}</style><div id="w"><div class="t">${esc(title)}</div>${svg}</div>`;
  const shots = await inPage(false, 2, async (page) => {
    await page.setContent(html);
    const box = (await page.locator('#w').boundingBox())!;
    const res: Record<string, Buffer> = {};
    if (want.has('png') || want.has('docx')) res.png = await page.locator('#w').screenshot({ type: 'png' });
    if (want.has('jpeg')) res.jpeg = await page.locator('#w').screenshot({ type: 'jpeg', quality: 92 });
    if (want.has('pdf')) res.pdf = Buffer.from(await page.pdf({ width: `${Math.ceil(box.width)}px`, height: `${Math.ceil(box.height) + 2}px`, printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } }));
    return res;
  });
  if (want.has('png')) out.push({ format: 'png', bytes: shots.png });
  if (want.has('jpeg')) out.push({ format: 'jpeg', bytes: shots.jpeg });
  if (want.has('pdf')) out.push({ format: 'pdf', bytes: shots.pdf });
  if (want.has('docx')) {
    const { w: pw, h: ph } = pngSize(shots.png), width = Math.min(620, Math.round(pw / 2)), height = Math.round((width * ph) / pw);
    const doc = new Document({ sections: [{ children: [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(title)] }), ...(summary ? [new Paragraph({ children: [new TextRun(summary)] })] : []),
      new Paragraph({ children: [new ImageRun({ type: 'png', data: shots.png, transformation: { width, height }, altText: { title, description: summary || title, name: title } })] })] }] });
    out.push({ format: 'docx', bytes: Buffer.from(await Packer.toBuffer(doc)) });
  }
  void w; void h;
  return out;
}

// --- Documents -----------------------------------------------------------------------------------------------------------------------------------------
const CSS = `@page{margin:18mm}body{font:15px/1.6 ${FONT};color:${C.body};max-width:46rem;margin:0 auto;padding:1.5rem}h1,h2,h3,h4{color:${C.ink};line-height:1.25}h1{font-size:1.9rem;border-bottom:2px solid ${C.brand};padding-bottom:.3rem}h2{font-size:1.4rem;margin-top:2rem}`
  + `table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid ${C.line};padding:.4rem .6rem;text-align:left;vertical-align:top}th{background:${C.soft};color:${C.ink}}code{background:${C.soft};padding:.1rem .3rem;border-radius:3px}pre{background:${C.soft};padding:1rem;overflow:auto;border-radius:6px}`
  + `pre code{background:none;padding:0}blockquote{border-left:4px solid ${C.brand};margin:1rem 0;padding:.2rem 1rem;color:${C.body};background:${C.soft}}img{max-width:100%}a{color:${C.brand}}`;

/** Diagrams are placed in a document as ![what it shows](artifact:ART-2026-0001); the caller supplies the pictures. A missing one is said, not hidden. */
export function withPictures(md: string, pics: Map<string, Buffer>): string {
  return md.replace(/!\[([^\]]*)\]\(artifact:([A-Z]+-\d{4}-\d{4})\)/g, (_m, alt: string, code: string) => (pics.has(code) ? `![${alt}](data:image/png;base64,${pics.get(code)!.toString('base64')})` : `*(the picture ${code} is not available)*`));
}
export const documentHtml = (md: string, title: string) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style>${marked.parse(md, { async: false }) as string}`;
const plain = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<\/(p|h\d|li|tr|div|pre|blockquote)>/g, '\n').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

function inlineRuns(tokens: Token[] | undefined, style: { bold?: boolean; italics?: boolean; code?: boolean } = {}): (TextRun | ImageRun)[] {
  const out: (TextRun | ImageRun)[] = [];
  for (const t of tokens ?? []) {
    if (t.type === 'strong') out.push(...inlineRuns((t as Tokens.Strong).tokens, { ...style, bold: true }));
    else if (t.type === 'em') out.push(...inlineRuns((t as Tokens.Em).tokens, { ...style, italics: true }));
    else if (t.type === 'del') out.push(...inlineRuns((t as Tokens.Del).tokens, style));
    else if (t.type === 'codespan') out.push(new TextRun({ text: (t as Tokens.Codespan).text, font: 'Consolas', bold: style.bold, italics: style.italics, shading: { type: ShadingType.CLEAR, fill: C.soft.replace('#', '') } }));
    else if (t.type === 'link') out.push(...inlineRuns((t as Tokens.Link).tokens, { ...style }), new TextRun({ text: ` (${(t as Tokens.Link).href})`, color: C.brand.replace('#', '') }));
    else if (t.type === 'br') out.push(new TextRun({ break: 1 }));
    else if (t.type === 'image') {
      const href = (t as Tokens.Image).href, m = href.match(/^data:image\/png;base64,(.+)$/);
      if (m) { const data = Buffer.from(m[1], 'base64'), { w, h } = pngSize(data), width = Math.min(620, Math.round(w / 2)); out.push(new ImageRun({ type: 'png', data, transformation: { width, height: Math.round((width * h) / w) }, altText: { title: (t as Tokens.Image).text, description: (t as Tokens.Image).text, name: 'picture' } })); }
      else out.push(new TextRun({ text: `[${(t as Tokens.Image).text}]`, italics: true }));
    } else if ('tokens' in t && Array.isArray((t as { tokens?: Token[] }).tokens)) out.push(...inlineRuns((t as { tokens: Token[] }).tokens, style));
    else out.push(new TextRun({ text: (t as { text?: string }).text ?? (t as { raw: string }).raw, bold: style.bold, italics: style.italics }));
  }
  return out;
}
const LEVELS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

async function docx(md: string): Promise<Buffer> {
  const numbering: { reference: string; levels: { level: number; format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: string; alignment: (typeof AlignmentType)[keyof typeof AlignmentType] }[] }[] = [];
  const blocks = (tokens: Token[], level = 0): (Paragraph | Table)[] => {
    const out: (Paragraph | Table)[] = [];
    for (const t of tokens) {
      if (t.type === 'heading') out.push(new Paragraph({ heading: LEVELS[Math.min((t as Tokens.Heading).depth, 6) - 1], children: inlineRuns((t as Tokens.Heading).tokens) as TextRun[] }));
      else if (t.type === 'paragraph') out.push(new Paragraph({ spacing: { after: 120 }, children: inlineRuns((t as Tokens.Paragraph).tokens) }));
      else if (t.type === 'text') out.push(new Paragraph({ children: inlineRuns((t as Tokens.Text).tokens ?? [t]) }));
      else if (t.type === 'list') {
        const l = t as Tokens.List, ref = `ol${numbering.length}`;
        if (l.ordered) numbering.push({ reference: ref, levels: [0, 1, 2].map((i) => ({ level: i, format: LevelFormat.DECIMAL, text: `%${i + 1}.`, alignment: AlignmentType.START })) });
        for (const item of l.items) {
          const own = item.tokens.filter((x) => x.type !== 'list'), nested = item.tokens.filter((x) => x.type === 'list');
          out.push(new Paragraph({ ...(l.ordered ? { numbering: { reference: ref, level: Math.min(level, 2) } } : { bullet: { level: Math.min(level, 2) } }), children: inlineRuns(own.flatMap((x) => ('tokens' in x && Array.isArray(x.tokens) ? x.tokens : [x]))) }));
          out.push(...blocks(nested, level + 1));
        }
      } else if (t.type === 'table') {
        const tb = t as Tokens.Table;
        const row = (cells: Tokens.TableCell[], head: boolean) => new TableRow({ tableHeader: head, children: cells.map((c) => new TableCell({ shading: head ? { type: ShadingType.CLEAR, fill: C.soft.replace('#', '') } : undefined, children: [new Paragraph({ children: inlineRuns(c.tokens, { bold: head }) })] })) });
        out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [row(tb.header, true), ...tb.rows.map((r) => row(r, false))] }));
      } else if (t.type === 'code') out.push(new Paragraph({ shading: { type: ShadingType.CLEAR, fill: C.soft.replace('#', '') }, children: (t as Tokens.Code).text.split('\n').flatMap((line, i) => [new TextRun({ text: line, font: 'Consolas', size: 20, break: i ? 1 : 0 })]) }));
      else if (t.type === 'blockquote') out.push(...blocks((t as Tokens.Blockquote).tokens, level).map((p) => p));
      else if (t.type === 'hr') out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: C.line.replace('#', '') } }, children: [] }));
    }
    return out;
  };
  const children = blocks(marked.lexer(md));
  const doc = new Document({ numbering: { config: numbering }, styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } }, sections: [{ children }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

export async function renderDocument(md: string, title: string, formats: readonly DocumentFormat[], pics: Map<string, Buffer> = new Map()): Promise<Rendered[]> {
  const want = new Set(formats), out: Rendered[] = [], full = withPictures(md, pics);
  if (want.has('md')) out.push({ format: 'md', bytes: Buffer.from(md.endsWith('\n') ? md : `${md}\n`) });
  const html = documentHtml(full, title);
  if (want.has('html')) out.push({ format: 'html', bytes: Buffer.from(html) });
  if (want.has('txt')) out.push({ format: 'txt', bytes: Buffer.from(`${plain(html)}\n`) });
  if (want.has('docx')) out.push({ format: 'docx', bytes: await docx(full) });
  if (want.has('pdf')) out.push({ format: 'pdf', bytes: await inPage(false, 1, async (page) => { await page.setContent(html); return Buffer.from(await page.pdf({ format: 'A4', printBackground: true, margin: { top: '16mm', right: '16mm', bottom: '16mm', left: '16mm' } })); }) });
  return out;
}
