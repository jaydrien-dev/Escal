import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A fingerprint of everything that goes into the machine image. It is written into the image when the image is built, and compared when a snapshot is made, so a snapshot is only ever made from an image that has today's code. */
export function imageHash(): string {
  const h = createHash('sha256');
  for (const f of ['computer.ts', 'browser.ts', 'live.ts', 'portal.ts', 'scenarios.ts']) { try { h.update(readFileSync(join(import.meta.dirname, f))); } catch { h.update(`missing:${f}`); } }
  return h.digest('hex').slice(0, 16);
}
