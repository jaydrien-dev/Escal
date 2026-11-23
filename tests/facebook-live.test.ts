import { expect, test } from 'vitest';
import { checkFacebook } from '../marketing/connections.ts';

// Reads the page's name with the real key from .env. Posts NOTHING. Off unless LIVE_FB=1: `LIVE_FB=1 node --env-file=.env node_modules/vitest/vitest.mjs run tests/facebook-live.test.ts`.
test.skipIf(process.env.LIVE_FB !== '1')('the real page and key are accepted by Facebook (read only)', async () => {
  const r = await checkFacebook(process.env);
  console.log('FACEBOOK CHECK', r.ok ? `ok, page "${r.name}"` : r.reason);
  expect(r.ok).toBe(true);
});
