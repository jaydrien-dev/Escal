import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { refuseRealData } from '../config/stage.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { appendTestMessage, createTestFolder, type ImapTransport } from '../integrations/imap.ts';
import { addTestMail, connectMailbox, type MailDeps } from '../integrations/mailbox.ts';
import { fixtureAssist, storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

// Synthetic test mail: the one thing that ever writes to a mailbox. It writes only to a folder called Escal-test, only text that passes the same
// real-data screen as an upload, only for an admin, and it is audited.
const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex') };
const DIR = join(import.meta.dirname, '..', 'fixtures', 'synthetic');

function fake() {
  const sent: string[] = [], appended: { command: string; body: string }[] = [];
  const t: ImapTransport = {
    async send(cmd) { sent.push(cmd); return { ok: true, raw: Buffer.from('A1 OK done\r\n') }; },
    async appendLiteral(command, body) { appended.push({ command, body: body.toString('utf8') }); return { ok: true, raw: Buffer.from('A1 OK done\r\n') }; },
    close() {},
  };
  return { t, sent, appended, connect: async () => t };
}

test('every built-in test email is synthetic: it passes the real-data screen', () => {
  const names = ['multi-supplier', 'amendment', 'mid-validity-change', 'mixed-language', 'order-confirmation', 'client-enquiry', 'client-question', 'client-thanks', 'payment-change'];
  expect(readdirSync(DIR)).toEqual(expect.arrayContaining(names.map((n) => `${n}.eml`)));
  for (const n of names) expect(() => refuseRealData(readFileSync(join(DIR, `${n}.eml`), 'utf8')), n).not.toThrow();
});

test('test mail goes only into a folder called Escal-test, only if it is synthetic, with the message carried after the command', async () => {
  const f = fake();
  await createTestFolder(f.t, 'Escal-test');
  expect(f.sent).toEqual(['CREATE "Escal-test"']);
  for (const bad of ['INBOX', 'Escal-test/sub', 'escal-test', 'Escal-test"; DELETE', '[Gmail]/Sent Mail', '']) {
    await expect(createTestFolder(f.t, bad), bad).rejects.toThrow('only goes in a folder called Escal-test');
    await expect(appendTestMessage(f.t, bad, Buffer.from('From: a@b.example.test\n\nhi')), bad).rejects.toThrow('only goes in a folder called Escal-test');
  }
  await appendTestMessage(f.t, 'Escal-test', Buffer.from('From: a@b.example.test\nSubject: hi\n\nbody\n'));
  expect(f.appended).toHaveLength(1);
  expect(f.appended[0].command).toBe('APPEND "Escal-test" (\\Seen)');
  expect(f.appended[0].body).toBe('From: a@b.example.test\r\nSubject: hi\r\n\r\nbody\r\n'); // mail uses CRLF line ends
  // a real address is refused, so nothing real can ever be written to a mailbox
  await expect(appendTestMessage(f.t, 'Escal-test', Buffer.from('From: someone@gmail.com\n\nhi'))).rejects.toThrow('synthetic test data only');
  expect(f.appended).toHaveLength(1);
  // a server that says no is reported, and a connection that cannot append says so
  const no: ImapTransport = { async send() { return { ok: true, raw: Buffer.alloc(0) }; }, async appendLiteral() { return { ok: false, raw: Buffer.from('A1 NO nope\r\n') }; }, close() {} };
  await expect(appendTestMessage(no, 'Escal-test', Buffer.from('From: a@b.example.test\n\nx'))).rejects.toThrow('did not accept');
  await expect(appendTestMessage({ send: no.send, close() {} }, 'Escal-test', Buffer.from('From: a@b.example.test\n\nx'))).rejects.toThrow('cannot add test mail');
});

test('an admin adds the built-in test emails to a connected mailbox; it is audited, an employee cannot, and it writes nothing outside the one folder', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const emp = await addMember(db, a, 'e@x.test', 'employee');
  const f = fake();
  const id = await connectMailbox(a, { host: 'Mail.Example.Test', username: 'me@mail.example.test', password: 'pw-123456' }, ENV);
  const deps: MailDeps = { st: storage(), assist: fixtureAssist(a), router: pendingRouter, connect: f.connect, net: { env: ENV, fetch: vi.fn() as unknown as typeof fetch } };
  await expect(addTestMail(await authenticate(db, emp.token), id, deps)).rejects.toThrow('admin only');
  expect(f.appended).toHaveLength(0);
  expect(await addTestMail(a, id, deps)).toBe(9);
  expect(f.appended).toHaveLength(9);
  expect(f.appended.every((m) => m.command === 'APPEND "Escal-test" (\\Seen)')).toBe(true);
  expect(f.sent.filter((c) => !/^(LOGIN|AUTHENTICATE|LOGOUT|CREATE "Escal-test")/.test(c))).toEqual([]); // no other command was sent
  expect(f.appended.some((m) => m.body.includes('Quote for WIDGET-A'))).toBe(true);
  const [aud] = await a.dal.find<{ after: { folder: string; messages: number } }>('audit_log', { action: 'mailbox.test_mail_added' });
  expect(aud.after).toEqual({ folder: 'Escal-test', messages: 9 });
});

import { setFolders, setSentFolders } from '../integrations/mailbox.ts';
// --- what the first real try showed: the test folder was marked as a sent folder, so its mail was never treated as coming from a client -------------

test('the test folder is never a sent folder, so its mail is read as inbound; a second run of the tool adds mail with new Message-IDs', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const f = fake();
  const id = await connectMailbox(a, { host: 'Mail.Example.Test', username: 'me@mail.example.test', password: 'pw-123456' }, ENV);
  await setFolders(a, id, ['Escal-test', 'Sent']);
  await setSentFolders(a, id, ['Escal-test', 'Sent']); // what ticking both boxes did
  expect((await a.dal.find<{ sent_folders: string[] }>('mailboxes', { connection_id: id }))[0].sent_folders).toEqual(['Sent']);
  const deps: MailDeps = { st: storage(), assist: fixtureAssist(a), router: pendingRouter, connect: f.connect, net: { env: ENV, fetch: vi.fn() as unknown as typeof fetch } };
  await addTestMail(a, id, deps); await addTestMail(a, id, deps);
  const ids = f.appended.map((m) => m.body.match(/^Message-ID: (.*)\r$/m)![1]);
  expect(ids).toHaveLength(18);
  expect(new Set(ids).size).toBe(18); // every message of both runs is its own mail
  expect(ids.every((x) => /^<tm-[0-9a-f]{8}-\d+@example\.test>$/.test(x))).toBe(true);
});
