import { raiseAlert } from '../agents/loops.ts';
import { onDeadJob } from '../agents/team.ts';
import type { Mailer } from '../approvals/stale.ts';
import { alertEmail } from '../config/usage.ts';

// A job that used all its tries (Session 26): everyone in the business gets an urgent line in the bell (the same alert the hourly "jobs that did not finish" check would raise, under the
// same key, so it never shows twice) and the address an admin set in Settings gets one email: the helper's name and the job's title, nothing else.
export function registerDeadJobAlert(mail?: Mailer, base = ''): void {
  onDeadJob(async ({ dal, id, agent, goal, attempts, reason }) => {
    await raiseAlert(dal, { id: 'failed_jobs', agent: 'admin' }, { key: `job:${id}`, source: `agent_task:${id}`, urgent: true, link: '/inbox', summary: `A helper's job failed ${attempts} times and was given up: ${goal.slice(0, 80)}`, reason: `The last problem: ${reason}. Nothing was changed. Ask again in the chat.` }).catch(() => undefined);
    const to = await alertEmail(dal);
    if (mail && to) await mail.send({ to, subject: 'A helper could not finish a job', text: `The ${agent} helper tried ${attempts} times and gave up on: ${goal.slice(0, 120)}\n\nOpen: ${base}/inbox` }).catch(() => undefined);
  });
}
