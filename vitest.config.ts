import { defineConfig } from 'vitest/config';

// Each test boots an in-process Postgres and hashes passwords (argon2id); 5 s is too tight under load.
export default defineConfig({ test: { testTimeout: 60000, hookTimeout: 60000, env: { CREDENTIAL_KEY: 'cd'.repeat(32), PORTAL_BLOCKS: '1' } } });
