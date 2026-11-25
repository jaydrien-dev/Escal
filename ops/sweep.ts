import { escalateOverdue } from '../approvals/approvals.ts';
import { sweepStale, type Mailer } from '../approvals/stale.ts';
import { sweepSignalsOften } from '../accounting/signals.ts';
import { allPaused } from '../agents/core.ts';
import { sweepOperator } from '../agents/operator.ts';
import { runLoops } from '../agents/loops.ts';
import { beat } from '../agents/overview.ts';
import { fileNewOften, monthPackOften } from '../agents/filing.ts';
import { runQueued } from '../agents/team.ts';
import { sweepAutopilot } from '../chat/autopilot.ts';
import { sweepCases } from '../chat/case.ts';
import { sweepMeetingsOften } from '../chat/clientmeetings.ts';
import { sweepChainOften } from '../chat/chain.ts';
import { sweepChasesOften } from '../chat/chase.ts';
import { sweepQuietOften } from '../chat/followup.ts';
import { sweepGoals } from '../chat/goals.ts';
import { sweepRenewalsOften } from '../chat/renewals.ts';
import { sweepRepeatsOften } from '../chat/repeat.ts';
import { proposePricesOften } from '../extraction/priceproposal.ts';
import { proposeLessonsOften } from '../agents/lessons.ts';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { useModel } from '../agents/llm.ts';
import { modelIdFor } from '../config/models.ts';
import type { ChatDeps } from '../chat/chat.ts';

// The background pass: once a minute, for every business, the helpers' standing checks, the sweeps that PREPARE previews, the operator and the waiting jobs.
// It lives here (Session 26) so it can run inside the web server (the default) or alone in `npm run worker` (SWEEP=external on the web server). A pass for one
// business is not awaited before the next, and a pass that is still going is not started twice.
export function startSweep(db: Queryable, d: ChatDeps, mail?: Mailer, base?: string, everyMs = 60_000): () => void {
  const busy = new Set<string>();
  const pass = async (id: string) => {
    const dal = new TenantDal(db, id);
    useModel(await modelIdFor(dal)); // this business's chosen assistant, for everything this pass starts (undefined: the host's model)
    beat(dal.tenantId); // the Helpers tab says when the background pass last visited
    if (await allPaused(dal)) return; // the big red button: nothing automatic runs
    await runLoops(dal, d).catch(() => 0); // the helpers' recurring checks put alerts in the Inbox; they never send or change anything
    await sweepGoals(dal).catch(() => 0); // a goal that slips raises one alert a week
    await sweepChainOften(dal).catch(() => 0); // the next step of an order is prepared for one tap; nothing is sent
    await fileNewOften(dal).catch(() => 0); // the Admin helper gives anything new its unique code and its place
    await monthPackOften(dal).catch(() => false); // in the first days of a month: last month's pack is ready (an alert, nothing more)
    await proposePricesOften(dal).catch(() => 0); // prices read from documents wait for a person as one card each
    await proposeLessonsOften(dal, d.jev).catch(() => 0); // the same kind of change made again and again becomes one proposal for a person
    await sweepQuietOften(dal).catch(() => 0); // an approved quote met by silence gets a follow-up drafted for one tap; nothing is sent
    await sweepRepeatsOften(dal).catch(() => 0); // the same order as last time, when a rule or a regular client's own pattern says it is due: a preview, never final
    await sweepRenewalsOften(dal).catch(() => 0); // an agreement on record that is about to end: a note asking to renew is prepared (client) or put in the Inbox (supplier)
    await sweepChasesOften(dal).catch(() => 0); // a supplier who has not answered, a regular client gone quiet: a nudge is prepared for one tap; nothing is sent
    await sweepSignalsOften(dal).catch(() => 0); // payments that really arrived (read-only key) become one alert each; an unreadable service is said so, nothing is assumed
    await sweepMeetingsOften(dal).catch(() => 0); // a calendar event in the next day that names a client: one alert linking to their chat
    await escalateOverdue(dal).catch(() => []); // past its deadline an approval escalates to a person; it is never approved by itself
    await sweepStale(dal, mail, base).catch(() => undefined); // an overdue card emails the owner once; after a week unanswered it is "not done", never approved
    await sweepCases(dal, d.team).catch(() => 0); // new client mail: the helpers start on it together in that client's chat
    await sweepAutopilot(dal).catch(() => 0); // a kind of message people keep approving unchanged now goes by itself (sending must be on); the report shows it
    await sweepOperator(dal, d.team?.brain).catch(() => 0); // the operator decides the next few jobs for the helpers and starts them; they run just below
    if (d.team) await runQueued(dal, d.team).catch(() => 0); // waiting jobs (a restart, a retry that is due) are started side by side
  };
  const timer = setInterval(() => {
    void (async () => {
      for (const id of await listTenantIds(db)) {
        if (busy.has(id)) continue; // this business's last pass is still working: not twice, and it never holds up the others
        busy.add(id);
        void pass(id).catch(() => undefined).finally(() => busy.delete(id));
      }
    })().catch(() => undefined);
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
