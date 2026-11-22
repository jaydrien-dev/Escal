import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerStandingLoops } from '../agents/standing.ts';
import { smtpSender } from '../web/digest.ts';
import { realDeps } from '../web/server.ts';
import { registerDeadJobAlert } from './deadjob.ts';
import { openPostgres } from './postgres.ts';
import { prepare } from './start.ts';
import { startSweep } from './sweep.ts';

// `npm run worker` (Session 26): the background pass on its own, in a second process on the same Postgres as the web server (POSTGRES_URL, set the web server's SWEEP=external).
// A queued job is a row, so it survives either process dying; a job whose process died stops beating and is put back by whichever pass notices.
// Not covered by this process: the mailbox poll, file sync, daily email and backups (the web server keeps those), and the live view of a helper's browser: a job run here
// has no screen to watch or take over, so keep E2B_API_KEY off the worker if jobs that need a screen must stay in the web server.
export async function runWorker(): Promise<() => Promise<void>> {
  const url = process.env.POSTGRES_URL;
  if (!url) throw new Error('The worker needs POSTGRES_URL: the built-in database can only be opened by one process.');
  const db = openPostgres(url, process.env.POSTGRES_ADMIN_URL);
  await prepare(db);
  const root = process.env.STORAGE_ROOT ?? './storage';
  mkdirSync(root, { recursive: true });
  registerStandingLoops();
  const sender = smtpSender() ?? undefined, base = (process.env.PUBLIC_BASE_URL ?? process.env.OAUTH_REDIRECT_BASE_URL)?.replace(/\/$/, '');
  registerDeadJobAlert(sender, base);
  const stop = startSweep(db, realDeps({ root }), sender && base ? sender : undefined, base);
  console.log('Escal worker is running.');
  return async () => { stop(); await db.close(); };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stop = await runWorker();
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => void stop().finally(() => process.exit(0)));
}
