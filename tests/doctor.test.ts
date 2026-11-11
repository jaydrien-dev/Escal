import { expect, test } from 'vitest';
import { checkEnv } from '../ops/doctor.ts';

const find = (lines: ReturnType<typeof checkEnv>, area: string) => lines.find((l) => l.area === area)!;

test('the doctor says what to do for an empty setup, prints no secret, and names the three redirect addresses', () => {
  const empty = checkEnv({});
  expect(find(empty, 'Credential key').level).toBe('todo');
  expect(find(empty, 'Google').level).toBe('todo');
  expect(find(empty, 'WhatsApp (Twilio)').level).toBe('later');
  const good = checkEnv({ CREDENTIAL_KEY: 'ab'.repeat(32), OAUTH_REDIRECT_BASE_URL: 'https://app.example.test', GOOGLE_CLIENT_ID: '123-abc.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'GOCSPX-SECRETVALUE', MICROSOFT_CLIENT_ID: '8f14e45f-ceea-467f-a9d1-0a1b2c3d4e5f', MICROSOFT_CLIENT_SECRET: 'abc~SECRETVALUE', OPENROUTER_API_KEY: 'sk-or-v1-SECRETVALUE', LLM_MODEL: 'anthropic/claude-haiku-5.5' });
  for (const a of ['Credential key', 'Public address', 'Google', 'Microsoft', 'Language model']) expect(find(good, a).level, a).toBe('ok');
  const addr = find(good, 'Public address').text;
  for (const p of ['/settings/connect/oauth/callback', '/settings/mailboxes/oauth/callback', '/settings/workplace/oauth/callback']) expect(addr).toContain(`https://app.example.test${p}`);
  expect(JSON.stringify(good)).not.toMatch(/SECRETVALUE|GOCSPX-S/);
});

test('the doctor catches the usual slips: a path on the address, http, a secret id instead of a secret value, a wrong key shape', () => {
  expect(find(checkEnv({ OAUTH_REDIRECT_BASE_URL: 'https://app.example.test/settings' }), 'Public address').level).toBe('bad');
  expect(find(checkEnv({ OAUTH_REDIRECT_BASE_URL: 'http://app.example.test' }), 'Public address').level).toBe('bad');
  expect(find(checkEnv({ OAUTH_REDIRECT_BASE_URL: 'http://localhost:3000' }), 'Public address').level).toBe('ok');
  expect(find(checkEnv({ CREDENTIAL_KEY: 'short' }), 'Credential key').level).toBe('bad');
  expect(find(checkEnv({ GOOGLE_CLIENT_ID: 'nope', GOOGLE_CLIENT_SECRET: 'x' }), 'Google').level).toBe('bad');
  expect(find(checkEnv({ MICROSOFT_CLIENT_ID: '8f14e45f-ceea-467f-a9d1-0a1b2c3d4e5f', MICROSOFT_CLIENT_SECRET: '1a2b3c4d-1111-2222-3333-444455556666' }), 'Microsoft').level).toBe('bad'); // the secret ID, not the value
  expect(find(checkEnv({ OPENROUTER_API_KEY: 'abc' }), 'Language model').level).toBe('bad');
  expect(find(checkEnv({ SMTP_HOST: 'mail.example.test' }), 'Email out').level).toBe('bad');
  expect(find(checkEnv({ SMTP_HOST: 'mail.example.test', SMTP_FROM: 'Team <hello@example.test>' }), 'Email out').level).toBe('ok');
});
