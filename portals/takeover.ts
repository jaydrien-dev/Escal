import type { Actor } from '../accounts/accounts.ts';
import { AccountError } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { FormRequest } from '../chat/forms.ts';
import type { ViewInput } from '../evals/portal/browser.ts';

// The live view (founder, 13 Nov 2026): when a helper meets a check only a person can pass, the person is shown the helper's browser for a moment and drives it with their own mouse
// and keyboard, then hands it back. Rules: only an open take-over question in THIS chat opens a view; only members of the organisation; the browser can still open only the one site;
// what the person types is never recorded (only how many clicks and keystrokes); every start and end is audited; it ends by itself when the question expires.
export interface MachineView { screenshot(): Promise<{ jpeg: Buffer; width: number; height: number; url: string }>; input(i: ViewInput): Promise<void>; takeover(on: boolean): Promise<void> }
const live = new Map<string, { view: MachineView; inputs: number }>();
const key = (tenantId: string, runId: string) => `${tenantId}:${runId}`;

export function openView(a: Actor, runId: string, view: MachineView) { live.set(key(a.dal.tenantId, runId), { view, inputs: 0 }); }
/** Closes the view and says how much a person did (a count, never what). */
export async function closeView(a: Actor, runId: string): Promise<number> {
  const v = live.get(key(a.dal.tenantId, runId));
  live.delete(key(a.dal.tenantId, runId));
  await appendAudit(a.dal, { actor: 'system:portal', action: 'portal.takeover_ended', entity: `portal_run:${runId}`, after: { inputs: v?.inputs ?? 0 } });
  return v?.inputs ?? 0;
}

/** The view for an open take-over question in a chat; anything else reads as missing. */
export async function viewFor(a: Actor, threadId: string, formId: string): Promise<{ req: FormRequest; view: { view: MachineView; inputs: number } }> {
  const [req] = await a.dal.find<FormRequest>('form_requests', { id: formId });
  const runId = req?.spec.takeover?.runId;
  const v = runId ? live.get(key(a.dal.tenantId, runId)) : undefined;
  if (!req || req.status !== 'open' || req.thread_id !== threadId || !v) throw new AccountError('That live view is not open any more.');
  return { req, view: v };
}

export async function viewShot(a: Actor, threadId: string, formId: string) { const { view } = await viewFor(a, threadId, formId); return view.view.screenshot(); }
export async function viewInput(a: Actor, threadId: string, formId: string, i: ViewInput): Promise<void> {
  const { view } = await viewFor(a, threadId, formId);
  await view.view.input(i);
  view.inputs++;
}
