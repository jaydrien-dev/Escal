import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// Inline actions on an Inbox alert (founder, 13 Nov 2026): the next step without opening the chat. Each chip sends a ready instruction to the helper in that client's chat (the same
// as typing it there; the helper's draft then waits for "Do it" like anything else), and a one-line box lets the person say it in their own words. Sending marks the alert done.
// Only alerts that point at a client's chat have these; the rest keep Done, Snooze and Not useful.
export const CHAT_LINK = /^\/chat\/t\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export interface AlertAct { key: string; text: string }
const ACTS: Record<string, AlertAct[]> = {
  unanswered: [{ key: 'reply', text: 'Please draft a reply to their last email.' }, { key: 'noted', text: 'Draft a short reply saying we have received it and will come back to them.' }],
  quiet: [{ key: 'nudge', text: 'Draft a short, friendly follow-up asking where they stand.' }],
};
export const actsFor = (alertKey: string, link: string | null): AlertAct[] => (link && CHAT_LINK.test(link) ? (ACTS[alertKey.split(':')[0]] ?? []) : []);

export function alertActions(c: Ctx, a: { id: string; key: string; link: string | null }): string {
  const acts = actsFor(a.key, a.link);
  if (!acts.length) return '';
  const act = `/inbox/alert/${esc(a.id)}/say`;
  return `<form method="post" action="${act}" class="snoozechips"><span class="muted">${esc(t(c.lang, 'alert.doForMe'))}</span> ${acts.map((x) => `<button name="act" value="${esc(x.key)}" class="chipbtn">${esc(t(c.lang, `alert.act.${x.key}`))}</button>`).join(' ')}</form>`
    + `<form method="post" action="${act}" class="sayline"><label class="sr" for="say-${esc(a.id)}">${esc(t(c.lang, 'alert.say'))}</label><input id="say-${esc(a.id)}" name="text" maxlength="500" placeholder="${esc(t(c.lang, 'alert.say'))}" required> <button>${esc(t(c.lang, 'alert.send'))}</button></form>`;
}
