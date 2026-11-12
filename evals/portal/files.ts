import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { llmAssist } from '../../extraction/extract.ts';

// Reading a file the browser agent downloaded (founder, 12 Nov 2026): the agent can fetch a statement, but the answer is often INSIDE it. This runs on the platform's side, never in
// the sandbox (so no model key goes there), and uses what the platform already has: a PDF's own text layer (exact, unpdf), and for a scanned PDF or a picture the vision reader that
// copies it into plain text (extraction/extract.ts, which a model can misread). The result says which way it was read, so a figure read from a picture is not passed off as exact.
export interface FileRead { how: 'text' | 'text layer' | 'vision' | 'unreadable'; text: string; note: string }
const MAX = 6000;
export type Transcribe = (req: { kind: 'pdf' | 'image'; bytes: Buffer; mediaType?: string }) => Promise<string>;

/** The text layer of a PDF, read in a child process with a 20 s limit (a damaged file can make the PDF library loop for minutes). */
export function pdfText(bytes: Buffer, limitMs = 20_000): Promise<string> {
  return new Promise((ok) => {
    const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(new URL('./pdf-child.ts', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); ok(''); }, limitMs);
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => { clearTimeout(timer); try { ok(String((JSON.parse(out) as { text?: string }).text ?? '')); } catch { ok(''); } });
    child.on('error', () => { clearTimeout(timer); ok(''); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(bytes.toString('base64'));
  });
}

export async function readFileText(name: string, bytes: Buffer, transcribe: Transcribe | undefined = llmAssist().transcribe): Promise<FileRead> {
  const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX)}\n[... ${t.length - MAX} more characters not shown]` : t);
  const isPdf = bytes.subarray(0, 5).toString('latin1') === '%PDF-', isPng = bytes[0] === 0x89 && bytes[1] === 0x50, isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!isPdf && !isPng && !isJpg) {
    if (!bytes.includes(0) && bytes.length) return { how: 'text', text: cut(bytes.toString('utf8')), note: 'A plain text file: read exactly.' };
    return { how: 'unreadable', text: '', note: `${name} is a ${/\.(xlsx?|docx?|zip)$/i.test(name) ? 'spreadsheet, document or archive' : 'binary'} file the platform cannot read here yet. Say so; do not guess what is in it.` };
  }
  if (isPdf) {
    const text = await pdfText(bytes); // '' when the file has no text layer, cannot be opened, or took too long
    if (text.replace(/\s/g, '').length >= 30) return { how: 'text layer', text: cut(text), note: 'Read from the PDF\'s own text layer: exact.' };
  }
  if (!transcribe) return { how: 'unreadable', text: '', note: 'This file is a picture (or a scanned PDF) and no vision reader is set up. Say so; do not guess.' };
  try {
    const text = await transcribe({ kind: isPdf ? 'pdf' : 'image', bytes, mediaType: isJpg ? 'image/jpeg' : 'image/png' });
    if (!text.trim()) return { how: 'unreadable', text: '', note: 'The vision reader found no text in this file. Say so.' };
    return { how: 'vision', text: cut(text), note: 'Read from a picture by a vision reader: it can misread a digit. Say in your answer that the figures were read from a picture and should be checked.' };
  } catch (e) { return { how: 'unreadable', text: '', note: `The vision reader failed (${String(e).slice(0, 80)}). Say so; do not guess.` }; }
}

/** What the agent is shown after read_file: the text as data, and how reliable it is. */
export const describeRead = (name: string, r: FileRead) => (r.how === 'unreadable' ? `Could not read ${name}: ${r.note}` : `Read ${name} (${r.how}). ${r.note}\n<data>${r.text}</data>`);
