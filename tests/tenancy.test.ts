import { readdirSync, readFileSync, statSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createTenant, TenantDal } from '../tenancy/dal.ts';
import { setFlag } from '../config/flags.ts';
import { appDb } from './helpers.ts';

test('cross-tenant read fails', async () => {
  const db = await appDb();
  const a = new TenantDal(db, await createTenant(db, 'A'));
  const b = new TenantDal(db, await createTenant(db, 'B'));
  await setFlag(a, 'whatsapp', true, 'u1');
  expect(await a.find('feature_flags', { flag: 'whatsapp' })).toHaveLength(1);
  expect(await b.find('feature_flags')).toHaveLength(0);
  expect(await b.find('audit_log')).toHaveLength(0);
  expect(await b.update('feature_flags', { enabled: false }, { flag: 'whatsapp' })).toBe(0);
});

test('tenant_id is required', () => {
  expect(() => new TenantDal({} as never, '')).toThrow();
  expect(() => new TenantDal({} as never, 'x')).toThrow();
});

test('no raw queries outside tenancy/', () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => {
      const p = `${d}/${f}`;
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const dirs = ['audit', 'config', 'accounts', 'ingestion', 'extraction', 'decisions', 'memory',
    'approvals', 'workflows', 'agents', 'strategy', 'integrations', 'evals'];
  const offenders = dirs
    .flatMap(walk)
    .filter((f) => f.endsWith('.ts') && /\.(query|exec)\(/.test(readFileSync(f, 'utf8')));
  expect(offenders).toEqual([]);
});
