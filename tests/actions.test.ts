import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS } from '../approvals/actions.ts';

const root = join(__dirname, '..');
const skip = new Set(['node_modules', 'tests', '.git', 'dist', 'fixtures', 'docs']);
const files = (d: string): string[] => readdirSync(d).flatMap((f) => skip.has(f) ? [] : statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith('.ts') ? [join(d, f)] : []);
const src = files(root).filter((f) => !f.endsWith('approvals\\actions.ts') && !f.endsWith('approvals/actions.ts')).map((f) => readFileSync(f, 'utf8')).join('\n');

describe('action registry', () => {
  it('lists every card kind the code creates', () => {
    const used = new Set([...src.matchAll(/(?:\bstep:\s*|_STEP\s*=\s*)'([a-z_]+)'/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThanOrEqual(10); // the scan itself must find the kinds
    expect([...used].filter((s) => !ACTIONS[s])).toEqual([]);
  });
  it('names only results the platform really writes', () => {
    const missing = Object.entries(ACTIONS).flatMap(([k, a]) => a.result.filter((r) => !src.includes(`'${r}'`)).map((r) => `${k}: ${r}`));
    expect(missing).toEqual([]);
  });
  it('lets money and identity kinds never go by themselves, and describes each one', () => {
    for (const [k, a] of Object.entries(ACTIONS)) {
      if (a.risk === 'money' || a.risk === 'identity') expect(a.rule, k).toBe('person');
      expect(a.label && a.preview, k).toBeTruthy();
      if (a.executor !== 'none') expect(a.result.length, k).toBeGreaterThan(0);
    }
  });
});
