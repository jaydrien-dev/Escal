import { extractText, getDocumentProxy } from 'unpdf';

// Reads the text layer of ONE pdf in a separate process (files.ts starts it with a time limit). A damaged file can make the PDF library spin for minutes; in its own process
// that costs one killed child, not a frozen platform. Input: the file as base64 on stdin. Output: {"text": "..."} on stdout.
let b64 = '';
process.stdin.setEncoding('utf8');
for await (const c of process.stdin) b64 += c;
try {
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(b64, 'base64')));
  const { text } = await extractText(pdf, { mergePages: true });
  process.stdout.write(JSON.stringify({ text }));
} catch (e) {
  process.stdout.write(JSON.stringify({ text: '', error: String(e).slice(0, 100) }));
}
