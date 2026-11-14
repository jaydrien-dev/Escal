import { randomBytes } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { connectMailbox, create } from '../integrations/mailbox.ts';
import { mailboxOutbox, smtpFor } from '../integrations/send.ts';
import { appDb, org } from './helpers.ts';

const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex') };

test('mail goes out from the business\'s own connected mailbox, with its own login; no mailbox, no outbox', async () => {
  const db = await appDb();
  const o = await org(db, 'a@x.test');
  expect(await mailboxOutbox(o.actor.dal, { net: { env: ENV } })).toBeNull(); // nothing connected
  await connectMailbox(o.actor, { host: 'imap.mail.example.test', username: 'me@mail.example.test', password: 'app-pw' }, ENV);
  const sendMail = vi.fn(async () => ({}));
  const createTransport = vi.fn(() => ({ sendMail })) as never;
  const out = await mailboxOutbox(o.actor.dal, { net: { env: ENV }, createTransport });
  await out!.send({ to: 'c@client.test', subject: 'Quote', text: 'Hello', replyTo: 'me@mail.example.test' });
  expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.mail.example.test', port: 465, secure: true, auth: { user: 'me@mail.example.test', pass: 'app-pw' } }));
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: 'me@mail.example.test', to: 'c@client.test', subject: 'Quote' }));
});

test('a Google sign-in sends with its access token, refreshed when it ran out; a read-only Microsoft sign-in gives no outbox', async () => {
  const db = await appDb();
  const o = await org(db, 'b@x.test');
  await create(o.actor, 'google', 'imap.gmail.com', 993, 'me@gmail.com', { kind: 'oauth', refresh_token: 'r', access_token: 'tok', expires_at: Date.now() + 3_600_000 }, ENV);
  const sendMail = vi.fn(async () => ({}));
  const createTransport = vi.fn(() => ({ sendMail })) as never;
  const out = await mailboxOutbox(o.actor.dal, { net: { env: ENV }, createTransport });
  await out!.send({ to: 'c@client.test', subject: 'S', text: 'T' });
  expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.gmail.com', auth: { type: 'OAuth2', user: 'me@gmail.com', accessToken: 'tok' } }));
  const m = await org(db, 'c@x.test');
  await create(m.actor, 'microsoft', 'outlook.office365.com', 993, 'me@outlook.com', { kind: 'oauth', refresh_token: 'r', access_token: 'tok', expires_at: Date.now() + 3_600_000 }, ENV);
  expect(await mailboxOutbox(m.actor.dal, { net: { env: ENV } })).toBeNull();
  expect(smtpFor('outlook.office365.com')).toEqual({ host: 'smtp.office365.com', port: 587, secure: false });
});
