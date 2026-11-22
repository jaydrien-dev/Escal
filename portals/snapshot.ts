import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { imageHash } from '../evals/portal/image-hash.ts';

// A booted browser, kept as an E2B snapshot (founder, 15 Nov 2026: "go on", after the checks showed pause/resume and snapshots are allowed on the account and keep RUNNING programs). A snapshot of a machine
// whose server and Chrome are already up starts a new machine in about a second, with Chrome still open; the site is then given by /navigate. So a browser costs about 2 seconds instead of about 11, and nothing
// runs while idle (a snapshot costs storage only). Three safeguards:
//  - the snapshot carries the machine server's first token, so a machine started from it is given a fresh one at once (/rekey) and the first is useless for it; the token is kept in a file that is never committed;
//  - the snapshot is only used when the machine's code is the code it was made from (a hash of the files that go into the image): a changed image makes it stale and it is made again by itself;
//  - anything wrong (no snapshot, stale, E2B refuses): the ordinary start is used, so a helper is never left without a browser.
const FILE = () => process.env.WARM_SNAPSHOT_FILE ?? join(process.cwd(), '.warm-snapshot.json');
export interface WarmSnapshot { id: string; token: string; hash: string; at: string }

/** The snapshot to start from, if there is one made from the current image. */
export function warmSnapshot(): WarmSnapshot | null {
  if (process.env.E2B_SNAPSHOT === '0') return null;
  try {
    if (!existsSync(FILE())) return null;
    const s = JSON.parse(readFileSync(FILE(), 'utf8')) as WarmSnapshot;
    return s.id && s.token && s.hash === imageHash() ? s : null;
  } catch { return null; }
}

let building: Promise<WarmSnapshot | null> | null = null;
/** Makes the snapshot if there is none (or it is stale): once at a time, in the background; the old one is deleted. Returns what it made, or null when it could not (and nothing breaks). */
export function ensureSnapshot(): Promise<WarmSnapshot | null> {
  if (!process.env.E2B_API_KEY || process.env.E2B_DESKTOP === '0' || process.env.E2B_SNAPSHOT === '0') return Promise.resolve(null);
  const have = warmSnapshot(); if (have) return Promise.resolve(have);
  return building ??= (async () => {
    try {
      const { RemoteComputer } = await import('../evals/portal/remote.ts');
      const { Sandbox } = await import('e2b');
      let old: WarmSnapshot | null = null; try { old = existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), 'utf8')) as WarmSnapshot : null; } catch { /* unreadable: ignore */ }
      const c = await RemoteComputer.start({ blank: true }, { username: '', password: '' }, { desktop: true });
      try {
        // Only from an image that has today's code: the image carries the fingerprint it was built from.
        const inImage = (await c.sbx.commands.run('cat /app/image-hash 2>/dev/null || true')).stdout.trim();
        if (inImage !== imageHash()) { console.log('The machine image is out of date (its code is not the current code): run `npm run build-image`, then the snapshot is made again by itself.'); return null; }
        await new Promise((ok) => setTimeout(ok, 2_000)); // let Chrome settle before it is frozen
        await c.sbx.commands.run('pkill ffmpeg || true'); // the video capture is not frozen into the snapshot (it would catch up in a burst after the restore); a machine starts its own when someone watches
        const info = await c.sbx.createSnapshot({ name: `escal-browser-${Date.now()}` });
        const made: WarmSnapshot = { id: info.snapshotId, token: c.token, hash: imageHash(), at: new Date().toISOString() };
        writeFileSync(FILE(), JSON.stringify(made));
        if (old?.id) await Sandbox.deleteSnapshot(old.id).catch(() => undefined);
        return made;
      } finally { await c.kill(); }
    } catch { return null; }
    finally { building = null; }
  })();
}

// Run by hand: node --env-file=.env --experimental-transform-types portals/snapshot.ts   (makes it now, and says how long it took)
if (process.argv[1]?.endsWith('snapshot.ts') && process.env.E2B_API_KEY) {
  const t0 = Date.now();
  if (warmSnapshot()) console.log('A current snapshot already exists (delete .warm-snapshot.json to make it again).');
  const s = await ensureSnapshot();
  console.log(s ? `snapshot ${s.id} made in ${((Date.now() - t0) / 1000).toFixed(1)} s` : 'no snapshot could be made');
}
