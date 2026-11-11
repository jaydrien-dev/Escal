import { AccountError } from '../accounts/accounts.ts';
import { connect as tlsConnect } from 'node:tls';
import { checkHost } from './net.ts';
import { refuseRealData } from '../config/stage.ts';

// A small read-only IMAP client (Session 13A). It can sign in, list folders, open one read-only (EXAMINE) and fetch messages
// without marking them (BODY.PEEK). `run` refuses every other command, so nothing here can change, move, delete or send mail.
// ponytail: one command at a time, no IDLE, no pipelining. Fine for a scheduled pull; add if a mailbox is too slow.
export interface ImapReply { ok: boolean; raw: Buffer }
// appendLiteral: only the test-mail tool below uses it (a command that carries a message after it).
export interface ImapTransport { send(command: string): Promise<ImapReply>; close(): void; appendLiteral?(command: string, body: Buffer): Promise<ImapReply> }
export type Auth = { kind: 'password'; user: string; password: string } | { kind: 'oauth'; user: string; token: string };

const READ_ONLY = /^(?:(?:CAPABILITY|LOGIN|AUTHENTICATE XOAUTH2|LIST|EXAMINE|UID SEARCH|LOGOUT)\b|UID FETCH [0-9]+ \(BODY\.PEEK\[\]\)$)/;
const quote = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`;
const clean = (s: string) => { if (/[\r\n\0]/.test(s)) throw new AccountError('Invalid value.'); return s; };

async function runRaw(t: ImapTransport, command: string, failure: string): Promise<Buffer> {
  if (!READ_ONLY.test(command)) throw new AccountError('That mail command is not allowed.');
  const r = await t.send(command);
  if (!r.ok) throw new AccountError(failure); // the server's own words are dropped: they can echo what we sent
  return r.raw;
}
const run = async (t: ImapTransport, command: string, failure: string) => (await runRaw(t, command, failure)).toString('latin1');

export async function login(t: ImapTransport, a: Auth): Promise<void> {
  clean(a.user);
  const cmd = a.kind === 'password'
    ? `LOGIN ${quote(clean(a.user))} ${quote(clean(a.password))}`
    : `AUTHENTICATE XOAUTH2 ${Buffer.from(`user=${a.user}\x01auth=Bearer ${clean(a.token)}\x01\x01`).toString('base64')}`;
  await run(t, cmd, 'Mailbox sign-in failed.');
}

export async function listFolders(t: ImapTransport): Promise<string[]> {
  const out = await run(t, 'LIST "" "*"', 'Could not list folders.');
  return [...out.matchAll(/^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (?:"((?:[^"\\]|\\.)*)"|(\S+))\s*$/gim)]
    .filter((m) => !/\\Noselect/i.test(m[1])).map((m) => (m[2] ?? m[3]).replace(/\\(.)/g, '$1'));
}

export async function openFolder(t: ImapTransport, folder: string): Promise<{ uidValidity: number }> {
  const out = await run(t, `EXAMINE ${quote(clean(folder))}`, 'Could not open the folder.');
  return { uidValidity: Number(out.match(/\[UIDVALIDITY (\d+)\]/i)?.[1] ?? 0) };
}

// UIDs above `after`, oldest first. (`n:*` always includes the newest message, so the filter matters.)
export async function uidsAfter(t: ImapTransport, after: number): Promise<number[]> {
  const out = await run(t, `UID SEARCH UID ${after + 1}:*`, 'Could not search the folder.');
  return (out.match(/^\* SEARCH([ \d]*)$/im)?.[1] ?? '').split(/\s+/).filter(Boolean).map(Number).filter((u) => u > after).sort((x, y) => x - y);
}

// UIDs of messages containing the words, oldest first. The words go in as one quoted string.
export async function searchText(t: ImapTransport, words: string): Promise<number[]> {
  const out = await run(t, `UID SEARCH TEXT ${quote(clean(words))}`, 'Could not search the folder.');
  return (out.match(/^\* SEARCH([ \d]*)$/im)?.[1] ?? '').split(/\s+/).filter(Boolean).map(Number).sort((x, y) => x - y);
}

export async function fetchMessage(t: ImapTransport, uid: number): Promise<Buffer> {
  const raw = await runRaw(t, `UID FETCH ${Number(uid)} (BODY.PEEK[])`, 'Could not read a message.');
  const head = raw.toString('latin1').match(/\{(\d+)\}\r\n/);
  if (!head) throw new AccountError('Could not read a message.');
  const start = head.index! + head[0].length;
  return raw.subarray(start, start + Number(head[1]));
}

// --- The one exception to "read only": synthetic test mail (founder, 11 Nov 2026) ---------------------------------------------------------------
// Stage A refuses real contact data, and a real inbox is full of it. To try the mail pull end to end, an admin can put the built-in synthetic emails
// into a folder of their own called Escal-test and point the pull at that folder alone. These two functions are the only code that writes to a mailbox:
// they work only on a folder named Escal-test, and only with text that passes the same real-data screen as an upload, so they can never put anything
// real, or anything anywhere else, into a mailbox.
const TEST_FOLDER = /^Escal-test$/;
export async function createTestFolder(t: ImapTransport, folder: string): Promise<void> {
  if (!TEST_FOLDER.test(folder)) throw new AccountError('Test mail only goes in a folder called Escal-test.');
  await t.send(`CREATE ${quote(folder)}`); // "already exists" is fine: either answer leaves the folder there
}
export async function appendTestMessage(t: ImapTransport, folder: string, bytes: Buffer): Promise<void> {
  if (!TEST_FOLDER.test(folder)) throw new AccountError('Test mail only goes in a folder called Escal-test.');
  refuseRealData(bytes.toString('utf8'));
  if (!t.appendLiteral) throw new AccountError('This connection cannot add test mail.');
  const r = await t.appendLiteral(`APPEND ${quote(folder)} (\\Seen)`, Buffer.from(bytes.toString('utf8').replace(/\r?\n/g, '\r\n')));
  if (!r.ok) throw new AccountError('The mail server did not accept a test message.');
}

// --- Real transport (TLS) ---------------------------------------------------------------------------------------------
// Finds the end of a tagged reply in the bytes so far, skipping over {n} literals. Returns null while it is incomplete.
export function scanReply(buf: Buffer, tag: string): { ok: boolean; end: number } | null {
  let pos = 0;
  for (;;) {
    const i = buf.indexOf('\r\n', pos, 'latin1');
    if (i < 0) return null;
    const line = buf.toString('latin1', pos, i);
    const done = line.match(new RegExp(`^${tag} (OK|NO|BAD)`));
    if (done) return { ok: done[1] === 'OK', end: i + 2 };
    const lit = line.match(/\{(\d+)\}$/);
    pos = lit ? i + 2 + Number(lit[1]) : i + 2;
    if (pos > buf.length && lit) return null;
  }
}

export function tlsTransport(host: string, port: number, env: Record<string, string | undefined> = process.env): Promise<ImapTransport> {
  checkHost(host, env);
  return new Promise((ok, bad) => {
    const sock = tlsConnect({ host, port, servername: host });
    sock.setTimeout(30000, () => sock.destroy(new AccountError('The mail server timed out.')));
    let buf = Buffer.alloc(0), waiting: ((b: Buffer) => void) | null = null, failed: Error | null = null, n = 0;
    const MAX = 64 * 1024 * 1024;
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); if (buf.length > MAX) sock.destroy(new AccountError('Reply too large.')); waiting?.(buf); });
    sock.on('error', (e) => { failed = new AccountError(`${host} could not be reached.`); void e; waiting?.(buf); bad(failed); });
    sock.on('close', () => { failed ??= new AccountError('The mail server closed the connection.'); waiting?.(buf); });
    const until = (test: (b: Buffer) => boolean) => new Promise<Buffer>((res, rej) => {
      const check = () => { if (test(buf)) { waiting = null; res(buf); } else if (failed) { waiting = null; rej(failed); } };
      waiting = check; check();
    });
    sock.once('secureConnect', () => {
      void until((b) => b.includes('\r\n')).then(() => { buf = Buffer.alloc(0); ok({
        async send(command) {
          const tag = `A${++n}`;
          sock.write(`${tag} ${command}\r\n`);
          let sentEmpty = false;
          const got = await until((b) => {
            if (!sentEmpty && /(^|\r\n)\+ ?[^\r]*\r\n$/.test(b.toString('latin1'))) { sentEmpty = true; sock.write('\r\n'); } // XOAUTH2 error challenge
            return scanReply(b, tag) !== null;
          });
          const r = scanReply(got, tag)!;
          buf = buf.subarray(r.end);
          return { ok: r.ok, raw: got.subarray(0, r.end) };
        },
        async appendLiteral(command, body) {
          const tag = `A${++n}`;
          sock.write(`${tag} ${command} {${body.length}}\r\n`);
          const first = await until((b) => /(^|\r\n)\+[^\r]*\r\n/.test(b.toString('latin1')) || scanReply(b, tag) !== null);
          const early = scanReply(first, tag); // the server said no before it asked for the message
          if (early) { buf = buf.subarray(early.end); return { ok: early.ok, raw: first.subarray(0, early.end) }; }
          buf = Buffer.alloc(0);
          sock.write(Buffer.concat([body, Buffer.from('\r\n')]));
          const got = await until((b) => scanReply(b, tag) !== null);
          const r = scanReply(got, tag)!;
          buf = buf.subarray(r.end);
          return { ok: r.ok, raw: got.subarray(0, r.end) };
        },
        close() { sock.destroy(); },
      }); }, bad);
    });
  });
}
