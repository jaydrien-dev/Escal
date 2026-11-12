import type { Actor } from '../accounts/accounts.ts';
import { t } from './i18n.ts';
import { summaryLine } from './inbox.ts';
import { esc, page, when, type Ctx } from './pages.ts';

// "What changed": the last two days in plain words, newest first, for an admin. Built from what the platform recorded in the audit trail, so it can say
// who did what and what was sent, and it cannot be edited here. Noisy things are counted, not listed.
const DAYS = 2, MAX = 80;
const ACTIONS = ['approval.approved', 'approval.rejected', 'approval.edited', 'client.created', 'client.opened_from_email', 'client.stage_changed', 'client.message_sent',
  'loop.raised', 'loop.alert_done', 'loop.alert_dismissed', 'price.book_updated', 'memory.approved', 'agent_task.done', 'agent_task.stopped', 'agent_task.failed'];
interface Row { action: string; actor: string; entity: string; at: Date | string; after: Record<string, unknown> | null }
export interface ActivityLine { at: Date | string; text: string }

export async function activity(a: Actor, now = new Date()): Promise<{ lines: ActivityLine[]; mail: number }> {
  if (a.role !== 'admin') return { lines: [], mail: 0 };
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const rows = (await Promise.all(ACTIONS.map((x) => a.dal.find<Row>('audit_log', { action: x })))).flat().filter((r) => new Date(r.at) > since);
  const people = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
  const who = (actor: string) => people.get(actor) ?? (actor.startsWith('agent:') ? `The ${actor.slice(6)} helper` : 'The platform');
  const idOf = (entity: string) => entity.slice(entity.indexOf(':') + 1);
  const client = async (entity: string) => (await a.dal.find<{ name: string }>('counterparties', { id: idOf(entity) }))[0]?.name ?? 'a client';
  const lines: ActivityLine[] = [];
  for (const r of rows) {
    let text: string | null = null;
    switch (r.action) {
      case 'approval.approved': case 'approval.rejected': case 'approval.edited': {
        const [ap] = await a.dal.find<{ proposal: { change: string } }>('approvals', { id: idOf(r.entity) });
        const verb = r.action === 'approval.approved' ? 'approved' : r.action === 'approval.edited' ? 'approved with a change' : 'turned down';
        text = ap ? `${who(r.actor)} ${verb}: ${summaryLine(ap.proposal.change)}` : `${who(r.actor)} ${verb} a card`;
        break;
      }
      case 'client.created': text = `${who(r.actor)} added the client ${await client(r.entity)}`; break;
      case 'client.opened_from_email': text = `A session was opened for ${await client(r.entity)} from their email`; break;
      case 'client.stage_changed': text = `${who(r.actor)} moved ${await client(r.entity)} to ${String(r.after?.stage ?? 'another stage')}`; break;
      case 'client.message_sent': text = `A message was sent to ${await client(r.entity)}`; break;
      case 'loop.raised': { const [al] = await a.dal.find<{ summary: string }>('loop_alerts', { id: idOf(r.entity) }); text = al ? `${who(r.actor)} raised: ${al.summary}` : null; break; }
      case 'loop.alert_done': text = `${who(r.actor)} closed an alert`; break;
      case 'loop.alert_dismissed': text = `${who(r.actor)} marked an alert not useful`; break;
      case 'price.book_updated': text = `${who(r.actor)} updated the price book (${Number(r.after?.added ?? 0)} added)`; break;
      case 'memory.approved': text = `${who(r.actor)} approved a fact for memory`; break;
      default: {
        const [job] = await a.dal.find<{ goal: string }>('agent_tasks', { id: idOf(r.entity) });
        const how = r.action === 'agent_task.done' ? 'finished' : r.action === 'agent_task.stopped' ? 'stopped' : 'could not finish';
        text = job ? `A helper ${how} a job: ${job.goal.slice(0, 80)}` : null;
      }
    }
    if (text) lines.push({ at: r.at, text });
  }
  const mail = (await a.dal.countActions(['mailbox.message_ingested'], since))['mailbox.message_ingested'] ?? 0;
  return { lines: lines.sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, MAX), mail };
}

export function activityPage(c: Ctx, v: { lines: ActivityLine[]; mail: number }): string {
  return page(c, t(c.lang, 'activity.title'), `<h1>${esc(t(c.lang, 'activity.title'))}</h1><p class="muted">${esc(t(c.lang, 'activity.intro'))}</p>`
    + (v.mail ? `<p>${esc(t(c.lang, 'activity.mail', { n: v.mail }))}</p>` : '')
    + (v.lines.length ? `<ul class="list">${v.lines.map((l) => `<li>${esc(l.text)}<br><span class="muted">${esc(when(c, l.at))}</span></li>`).join('')}</ul>` : `<p>${esc(t(c.lang, 'activity.none'))}</p>`)
    + `<p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'settings');
}
