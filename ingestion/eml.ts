// Minimal MIME reader for forwarded emails: headers, plain text body, attachments.
// ponytail: assumes UTF-8 text parts; other charsets need a decoder (add when a real mailbox shows one).
export interface Attachment { filename: string; mediaType: string; bytes: Buffer }
export interface Eml { from: string; replyTo: string; subject: string; date: string; text: string; attachments: Attachment[] }

type Headers = Record<string, string>;

function split(raw: Buffer): { headers: Headers; body: Buffer } {
  const s = raw.toString('latin1');
  const m = s.match(/\r?\n\r?\n/);
  const at = m?.index ?? -1;
  const head = m ? s.slice(0, at) : s;
  const body = m ? raw.subarray(at + m[0].length) : Buffer.alloc(0);
  const headers: Headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  return { headers, body };
}

const param = (h: string | undefined, name: string) =>
  (h ?? '').match(new RegExp(`${name}\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'))?.slice(1, 3).find((x) => x !== undefined);

// =?utf-8?B?...?= and =?utf-8?Q?...?= in headers
const words = (v: string) =>
  v.replace(/=\?[^?]+\?([BbQq])\?([^?]*)\?=/g, (_, e: string, t: string) =>
    e.toLowerCase() === 'b' ? Buffer.from(t, 'base64').toString('utf8') : qp(Buffer.from(t.replace(/_/g, ' '), 'latin1')).toString('utf8'));

function qp(b: Buffer): Buffer {
  const s = b.toString('latin1').replace(/=\r?\n/g, '');
  return Buffer.from(s.replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1');
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
  const e = (encoding ?? '').toLowerCase();
  if (e === 'base64') return Buffer.from(body.toString('latin1'), 'base64');
  if (e === 'quoted-printable') return qp(body);
  return body;
}

function walk(raw: Buffer, out: { texts: string[]; htmls: string[]; attachments: Attachment[] }): void {
  const { headers, body } = split(raw);
  const type = (headers['content-type'] ?? 'text/plain').split(';')[0].trim().toLowerCase();
  if (type.startsWith('multipart/')) {
    const boundary = param(headers['content-type'], 'boundary');
    if (!boundary) return;
    const parts = body.toString('latin1').split(`--${boundary}`).slice(1);
    for (const p of parts) {
      if (p.startsWith('--')) break; // closing delimiter
      walk(Buffer.from(p.replace(/^\r?\n/, ''), 'latin1'), out);
    }
    return;
  }
  const bytes = decode(body, headers['content-transfer-encoding']);
  const filename = param(headers['content-disposition'], 'filename') ?? param(headers['content-type'], 'name');
  if (filename || !type.startsWith('text/')) {
    out.attachments.push({ filename: words(filename ?? 'attachment'), mediaType: type, bytes });
  } else if (type === 'text/html') out.htmls.push(bytes.toString('utf8'));
  else out.texts.push(bytes.toString('utf8'));
}

export function parseEml(raw: Buffer): Eml {
  const { headers } = split(raw);
  const out = { texts: [] as string[], htmls: [] as string[], attachments: [] as Attachment[] };
  walk(raw, out);
  const html = out.htmls.join('\n').replace(/<br\s*\/?>|<\/p>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, '');
  return {
    from: words(headers.from ?? ''), replyTo: words(headers['reply-to'] ?? ''), subject: words(headers.subject ?? ''), date: headers.date ?? '',
    text: (out.texts.length ? out.texts.join('\n') : html).replace(/\r\n/g, '\n'),
    attachments: out.attachments,
  };
}
