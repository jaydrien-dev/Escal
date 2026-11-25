import { AccountError, type Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { ingest } from '../ingestion/ingest.ts';
import type { Storage } from '../extraction/extract.ts';
import { mayRunAutomatically, mayUseComputer } from '../config/usage.ts';
import { llmDecide, runAgent, type Computer, type Decide } from '../evals/portal/agent.ts';
import { describeRead, readFileText, type Transcribe } from '../evals/portal/files.ts';
import { askForm, chatForJob, type FormSpec } from '../chat/forms.ts';
import { askForCode, WAIT_MS } from './handover.ts';
import { pressAllowed, siteAllow } from './allow.ts';
import type { MachineView } from './takeover.ts';
import { captionOf, closeScreen, hideFromEmployees, openScreen, releaseScreen, screenNote, setActing, setAway, setScreenRun, setTakeable, stepGate, actGate, untilFree } from './screens.ts';
import { holdMachine, takeHeld } from './pool.ts';
import { getPortal, hasLogin, loginOf, portalsOn, saveLogin, type Portal, type Recipe } from './portals.ts';
import { fillParams, paramize, recipeFromSteps, replay, resolveParams, type RecipeParam, type RecipeStep } from './recipes.ts';
import { randomUUID } from 'node:crypto';

// Running a job on a portal (founder, 13 Nov 2026). The helper names the portal and the goal; this opens a fresh temporary computer, signs in, and either replays an approved
// recipe (no model) or lets the model drive (with a step budget, the repeat breaker and the "ask a person" exit). It can act on a site as a person would; a button that sends, pays, orders, deletes or closes asks a person first (agent.ts, `confirm`).
// Files it downloaded are stored as ordinary documents and go the normal way (reading, review, approval). Spend is counted in the daily ceiling; the pause switch stops it.
export interface MachineSession extends Computer {
  view?: MachineView; // optional: a person can watch and drive it
  extend?(): Promise<void>; // each step of work renews the machine's life (see LIFE_MS)
  navigate?(site: { url: string; extraOrigins: string[] }, login: { username: string; password: string; fields?: { label: string; value: string }[] }): Promise<void>; // the same machine for another site: lets it be kept for the helper's next job
  files(): Promise<{ name: string; bytes: Buffer }[]>; blocked(): Promise<string[]>; stop(): Promise<void>; seconds(): number }
export interface Machine {
  start(site: { url: string; extraOrigins: string[] }, login: { username: string; password: string; fields?: { label: string; value: string }[] }): Promise<MachineSession>;
  /** A blank browser, made ready before a site is known (it is given one with navigate); optional. */
  warm?(): Promise<MachineSession>;
}
export interface PortalDeps { machine: Machine; st: Storage; decide?: Decide; transcribe?: Transcribe; waitMs?: number; maxSteps?: number; preview?: boolean /* show a Do it card before a job that has no approved recipe */ }
const stopRequests = new Set<string>();
export const stopWanted = (runId: string) => stopRequests.has(runId);
export const clearStop = (runId: string) => stopRequests.delete(runId);
/** A person pressed Stop on a running job: it ends at its next step and says so. */
export async function requestStop(a: Actor, runId: string): Promise<void> {
  const [r] = await a.dal.find<{ status: string }>('portal_runs', { id: runId });
  if (!r || !['running', 'waiting_for_person'].includes(r.status)) throw new AccountError('That job is not running.');
  stopRequests.add(runId);
  await appendAudit(a.dal, { actor: a.profileId, action: 'portal.stop_requested', entity: `portal_run:${runId}` });
}
export interface RunRequest { portal: string; goal: string; requestedBy: string; taskId?: string; recipe?: string; threadId?: string | null; params?: Record<string, string> }
export interface RunOutcome {
  runId: string; status: 'done' | 'needs_person' | 'failed' | 'stopped'; how: 'model' | 'recipe' | 'model_after_recipe'; answer: string;
  files: { id: string; name: string }[]; skipped: string[]; reads: string[]; recipeProposed?: string;
}
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const safeName = (n: string) => n.replace(/^.*[\\/]/, '').replace(/[^\w.\- ]+/g, '_').slice(0, 100) || 'file';

export async function runPortal(a: Actor, d: PortalDeps, req: RunRequest): Promise<RunOutcome> {
  if (!(await portalsOn(a))) throw new AccountError('Using portals is switched off for your organisation. An admin can turn it on in Settings.');
  const portal = await getPortal(a, req.portal);
  if (portal.status !== 'approved') throw new AccountError(`The portal "${portal.name}" is ${portal.status}.`);
  if (await allPaused(a.dal)) throw new AccountError('Everything is paused, so nothing was started.');
  const goal = req.goal.trim().slice(0, 1500);
  if (!goal) throw new AccountError('Say what the job on the portal is.');
  const login = await loginOf(a, portal), loggedIn = hasLogin(login);
  // A recipe that signs in is used only when a login is stored for the site.
  const recipes = (await a.dal.find<Recipe>('portal_recipes', { portal_id: portal.id })).filter((r) => r.status === 'approved' && ((req.recipe && norm(r.name) === norm(req.recipe)) || norm(r.goal) === norm(goal)) && (loggedIn || !(r.steps as RecipeStep[]).some((x) => x.action === 'login')));
  const recipe = recipes[0];
  // The ceiling counts model calls; a recipe replay needs none, so it may still run at the limit.
  if (!recipe && !(await mayRunAutomatically(a.dal))) throw new AccountError('The daily limit for automatic work is reached, so no portal job was started.');

  if (!(await mayUseComputer(a.dal))) throw new AccountError('The daily limit on computer time is reached, so no portal job was started. An admin can raise it in Settings.');
  const runId = randomUUID();
  // A helper task keeps ONE machine and one screen for all its site jobs (portals/pool.ts): this job takes the kept machine if there is one, and the screen carries the id of the first job.
  const held = req.taskId ? await takeHeld(a, req.taskId) : undefined;
  const screenId = held?.screenId ?? runId; // a blank browser made ready beforehand has no screen yet: this job's id becomes the screen's
  let heldUsed = false, counted = held?.counted ?? 0;
  await a.dal.insert('portal_runs', { id: runId, portal_id: portal.id, recipe_id: recipe?.id ?? null, goal, requested_by: req.requestedBy, task_id: req.taskId ?? null, thread_id: req.threadId ?? null, how: recipe ? 'recipe' : 'model' });
  await appendAudit(a.dal, { actor: a.profileId, action: 'portal.run_started', entity: `portal_run:${runId}`, after: { portal: portal.id, name: portal.name, goal: goal.slice(0, 200), by: req.requestedBy, recipe: recipe?.id ?? null } });

  // Anything a job asks a person goes to the chat it came from (and only there); the run is marked as waiting while it does.
  const waitingFor = async <T,>(f: () => Promise<T>): Promise<T> => { await a.dal.update('portal_runs', { status: 'waiting_for_person' }, { id: runId }); setAway(a, screenId, true); try { return await f(); } finally { setAway(a, screenId, false); await a.dal.update('portal_runs', { status: 'running' }, { id: runId }); } };
  // The chat a question is asked in: the one the job came from, or a new one named for the site (the Inbox points to it).
  const chat = async () => { if (!req.threadId) { req.threadId = await chatForJob(a, null, `${portal.name}: needs you`); await a.dal.update('portal_runs', { thread_id: req.threadId }, { id: runId }); } return req.threadId; };
  const handOver = async (q: string) => { const t = await chat(); return waitingFor(() => askForCode(a.dal, runId, q, d.waitMs ?? WAIT_MS, t)); };
  const ask = async (spec: FormSpec) => { if (spec.fields.some((f) => f.type === 'password')) hideFromEmployees(a, screenId); const t = await chat(); return waitingFor(() => askForm(a.dal, { spec, runId, threadId: t, waitMs: d.waitMs ?? WAIT_MS })); };
  // A check only a person can pass: a card in the chat asks, and the person clicks the chat's own live screen (the click takes over at once), then presses "Hand back" on the card. The browser can still open only the one site.
  // Before a button that sends, pays, orders, deletes or closes something is pressed: exactly what is about to happen, and one "Do it". No answer is a no.
  const confirm = async (c: { button: string; url: string; typed: string[] }) => (pressAllowed(c.button, await siteAllow(a.dal, portal.id)) && await appendAudit(a.dal, { actor: 'agent:site', action: 'portal.button_allowed', entity: `portal:${portal.id}`, after: { button: c.button.slice(0, 60) } }).then(() => true, () => true)) || !!(await ask({ title: `Press "${c.button.slice(0, 60)}"?`, remember: null, fields: [], preview: { doLabel: 'Do it', lines: [`On ${c.url.slice(0, 200)}`, ...c.typed.map((x) => `Filled in - ${x}`), `Then press "${c.button.slice(0, 80)}".`, 'This can send, pay, order or change something on the site.'] } }));
  const takeOver = async (question: string): Promise<boolean> => {
    if (!m?.view) return false;
    setTakeable(a, screenId, true);
    try { return !!(await ask({ title: 'A person is needed on the page', intro: question, remember: null, fields: [], takeover: { runId: screenId } })); }
    finally { await releaseScreen(a, screenId); setTakeable(a, screenId, false); }
  };
  let loginTyped: { fields: { label: string; value: string; secret: boolean }[]; remember: boolean } | null = null;
  let how: RunOutcome['how'] = recipe ? 'recipe' : 'model';
  let answer = '', status: RunOutcome['status'] = 'failed', modelCalls = 0, seconds = 0, error: string | null = null;
  let steps: unknown[] = [], blocked: string[] = [], reads: string[] = [], proposed: string | undefined;
  let files: { name: string; bytes: Buffer }[] = [];
  const open = async () => {
    const asRun = { title: portal.name, adminOnly: loggedIn };
    if (held && !heldUsed) { // no new machine: the kept (or made-ready) one goes to this site
      heldUsed = true; await untilFree(a, screenId, () => stopRequests.has(runId)); setTakeable(a, screenId, false); // a person driving the idle browser is not interrupted; no hands during a replay
      await held.m.navigate!({ url: portal.url, extraOrigins: portal.extra_origins }, login);
      if (held.screenId) setScreenRun(a, screenId, runId, asRun);
      else if (held.m.view) openScreen(a, { runId: screenId, run: runId, kind: 'browser', agent: req.requestedBy.startsWith('agent:') ? req.requestedBy.slice(6) : null, title: portal.name, thread: () => req.threadId ?? null, adminOnly: loggedIn, view: held.m.view });
      return held.m;
    }
    const x = await d.machine.start({ url: portal.url, extraOrigins: portal.extra_origins }, login);
    // Its screen can be watched from now on (admins only if a signed-in site could show on it), and taken over while the helper works by its model.
    if (x.view) openScreen(a, { runId: screenId, run: runId, kind: 'browser', agent: req.requestedBy.startsWith('agent:') ? req.requestedBy.slice(6) : null, title: portal.name, thread: () => req.threadId ?? null, adminOnly: loggedIn, view: x.view });
    return x;
  };
  let m: MachineSession | null = null;
  try {
    let steps2: RecipeStep[] = recipe ? recipe.steps as RecipeStep[] : [];
    let needPerson = '';
    // Before a job the platform has not been told is fine (no approved recipe): say what it will do and wait for Do it. A recipe a person approved needs no second question.
    if (d.preview && !recipe) {
      const go = await ask({ title: `Open ${portal.name}?`, remember: null, fields: [], preview: { doLabel: 'Do it', lines: [`Goal: ${goal.slice(0, 200)}`, 'It works on the site like a person: it looks, fills in forms and downloads files. Before it presses anything that sends, pays, orders or deletes, you are asked again with exactly what it will do.', loggedIn ? 'It signs in with the stored login.' : 'No login is stored for this site; you will be asked if it needs one.', 'It takes about a minute and uses a little AI and computer time.'] } });
      if (!go) needPerson = 'The job was not approved, so the site was not opened.';
    }
    if (!needPerson && recipe && (recipe.params as RecipeParam[] | null)?.length) {
      // The dates (or other values) this recipe takes: from the request, in words or dates; whatever is missing is asked in the chat.
      const { values, missing } = resolveParams(recipe.params as RecipeParam[], req.params);
      if (missing.length) {
        const asRange = missing.length === 2 && missing[0].name === (recipe.params as RecipeParam[])[0].name; // a from and a to: one question, with the usual stretches to tap
        const got = await ask({ title: `Which days for "${recipe.name}"?`, intro: 'You can also ask in words next time, for example "last week".', remember: null,
          fields: asRange ? [{ key: 'range', label: 'Days', type: 'range' as const }] : missing.map((p) => ({ key: p.name, label: p.label, type: 'date' as const })) });
        if (!got) needPerson = 'Nobody chose the dates.';
        else {
          const v = got.values.range ?? '', pair = v.includes('..') ? v.split('..') : null;
          Object.assign(values, resolveParams(missing, asRange ? (pair ? { [missing[0].name]: pair[0], [missing[1].name]: pair[1] } : { range: v }) : got.values).values);
        }
      }
      steps2 = fillParams(steps2, values);
    }
    if (needPerson) { status = 'needs_person'; answer = needPerson; }
    else {
    m = await open();
    if (recipe) {
      const r = await replay(m, steps2, { handOver, transcribe: d.transcribe, filesExpected: recipe.files_expected, downloads: async () => (await m!.files()).length });
      if (r.ok) {
        status = 'done'; reads = r.reads; answer = `Recipe "${recipe.name}" ran (${r.stepsDone} steps).${r.finalPage ? `\nThe page it ended on (${r.finalPage.url}), as data:\n<data>${r.finalPage.text}</data>` : ''}${r.reads.length ? `\n${r.reads.join('\n')}` : ''}`;
        await a.dal.update('portal_recipes', { runs: Number(recipe.runs) + 1, failures: 0, last_ok_at: new Date().toISOString() }, { id: recipe.id });
      } else {
        // It did not work this time: say which step, count it, and let the model do the job on a fresh computer. Two failures in a row retire the recipe as broken.
        const failures = Number(recipe.failures) + 1;
        await a.dal.update('portal_recipes', { runs: Number(recipe.runs) + 1, failures, ...(failures >= 2 ? { status: 'broken' } : {}) }, { id: recipe.id });
        await appendAudit(a.dal, { actor: 'system:portal', action: 'portal.recipe_failed', entity: `portal_recipe:${recipe.id}`, after: { step: r.failedAt, reason: r.reason, broken: failures >= 2 } });
        if (r.asked) { status = 'needs_person'; answer = `The recipe stopped: ${r.reason}`; }
        else { await m.stop(); seconds += m.seconds() - counted; counted = 0; m = await open(); how = 'model_after_recipe'; }
      }
    }
    if (status !== 'done' && status !== 'needs_person') {
      if (how === 'model_after_recipe' && !(await mayRunAutomatically(a.dal))) throw new AccountError('The recipe failed and the daily limit for automatic work is reached, so the model did not take over.');
      const note = loggedIn ? '' : `${String.fromCharCode(10)}[Note from the platform: no login is stored for this site. If it asks you to sign in, use need_login on the sign-in page.]`;
      setTakeable(a, screenId, true);
      // A job has a wall-clock limit of its own (found live, 22 Nov: a site job ran 20+ minutes with no limit but its step count). PORTAL_JOB_MAX_MINUTES, default 10; 0 = none.
      const limitMs = (Number(process.env.PORTAL_JOB_MAX_MINUTES ?? 10) || 0) * 60_000, startedAt = Date.now();
      const out = await runAgent(m, goal + note, d.decide ?? llmDecide, d.maxSteps ?? 25, { confirm, handOver, transcribe: d.transcribe, askForm: ask, takeOver, site: portal.name, shouldStop: () => stopRequests.has(runId) || (limitMs > 0 && Date.now() - startedAt > limitMs), beforeStep: async () => { void m?.extend?.(); return stepGate(a, screenId, () => stopRequests.has(runId))(); }, beforeAct: () => actGate(a, screenId), onActing: (on) => setActing(a, screenId, on), onAction: (act, at, name) => screenNote(a, screenId, { kind: act.action, x: at?.x, y: at?.y, text: captionOf(act, name) }), onStep: (st) => a.dal.update('portal_runs', { steps: st.map((x) => ({ action: x.action.action, name: x.target?.name, result: x.result.split(String.fromCharCode(10))[0].slice(0, 100) })) }, { id: runId }).then(() => undefined, () => undefined) });
      setTakeable(a, screenId, false);
      if (out.login) loginTyped = { fields: out.login.fields, remember: out.login.remember && !!out.signedIn };
      modelCalls = out.modelCalls; steps = out.steps; answer = out.answer;
      if (limitMs > 0 && Date.now() - startedAt > limitMs && !stopRequests.has(runId)) answer = `The job ran longer than ${Math.round(limitMs / 60_000)} minutes, so the platform stopped it. What it had found so far: ${out.steps.slice(-1)[0]?.result?.slice(0, 300) ?? 'nothing'}`;
      status = out.status === 'done' ? 'done' : out.status === 'ask' ? 'needs_person' : 'stopped';
      stopRequests.delete(runId);
      if (status !== 'done') error = `The job ended: ${out.status}.`;
      files = await m.files();
      if (status === 'done' && how !== 'recipe') {
        const found = recipeFromSteps(out.steps), rs = found ? paramize(found) : null;
        const dup = (await a.dal.find<Recipe>('portal_recipes', { portal_id: portal.id })).some((r) => r.status !== 'retired' && norm(r.goal) === norm(goal));
        if (rs && !dup) {
          proposed = randomUUID();
          await a.dal.insert('portal_recipes', { id: proposed, portal_id: portal.id, name: goal.slice(0, 60), goal, steps: rs.steps, params: rs.params, files_expected: files.length, source_run_id: runId });
          await appendAudit(a.dal, { actor: 'system:portal', action: 'portal.recipe_proposed', entity: `portal_recipe:${proposed}`, after: { run: runId, steps: rs.steps.length, params: rs.params.length }, source: `portal_run:${runId}` });
        }
      }
    }
    if (m) { files = files.length ? files : await m.files(); blocked = await m.blocked(); }
    }
  } catch (e) {
    status = 'failed'; error = e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
    if (m) { files = await m.files().catch(() => []); blocked = await m.blocked().catch(() => []); }
  } finally {
    if (held && !heldUsed) holdMachine(a, req.taskId!, held, held.screenId ? undefined : 60_000); // this job never needed the kept machine (it was not approved, say): it stays kept for the next one
    else {
      // Kept for the helper's next job when this one ended well and the machine can switch sites; otherwise the screen ends and the machine is destroyed.
      const keep = !!(req.taskId && m && m.navigate && m.view && (status === 'done' || status === 'needs_person') && !error);
      if (m) seconds += m.seconds() - counted;
      if (m && keep) { setTakeable(a, screenId, true); holdMachine(a, req.taskId!, { m, screenId, counted: m.seconds() }); } // idle between jobs: a person may use the screen
      else { await closeScreen(a, screenId); if (m) await m.stop().catch(() => undefined); }
    }
  }

  // The sign-in details a person typed are kept (sealed) only if they ticked "remember" and the site accepted them.
  const typed = loginTyped as { fields: { label: string; value: string; secret: boolean }[]; remember: boolean } | null;
  if (typed?.remember) await saveLogin(a, portal, typed.fields).catch(() => undefined);

  // Files become ordinary documents: stored once, read by the normal pipeline, approved by people like anything else.
  const stored: { id: string; name: string }[] = [], skipped: string[] = [];
  for (const f of files) {
    const name = safeName(f.name);
    try {
      const doc = await ingest(a, d.st, { filename: name, bytes: f.bytes });
      stored.push({ id: doc.id, name });
      await appendAudit(a.dal, { actor: 'system:portal', action: 'portal.file_stored', entity: `source_document:${doc.id}`, after: { name, bytes: f.bytes.length, duplicate: doc.duplicate }, source: `portal_run:${runId}` });
    } catch (e) { skipped.push(`${name}: ${e instanceof Error ? e.message.slice(0, 120) : 'not stored'}`); }
  }
  // A person may be shown what the file says; the text of each stored file is read once here so the helper can cite it.
  if (!reads.length && stored.length && status === 'done') {
    for (const f of files.slice(0, 3)) reads.push(describeRead(safeName(f.name), await readFileText(f.name, f.bytes, d.transcribe)));
  }
  await a.dal.update('portal_runs', { status: status === 'needs_person' ? 'stopped' : status, how, answer: answer.slice(0, 4000), steps, document_ids: stored.map((s) => s.id), blocked, model_calls: modelCalls, sandbox_seconds: Math.round(seconds), error, finished_at: new Date().toISOString(), ...(recipe ? { recipe_id: recipe.id } : {}) }, { id: runId });
  await appendAudit(a.dal, { actor: 'system:portal', action: 'portal.run_finished', entity: `portal_run:${runId}`, after: { status, how, files: stored.length, model_calls: modelCalls, sandbox_seconds: Math.round(seconds), writes_stopped: blocked.filter((b) => b.startsWith('write:')).length, error } });
  return { runId, status, how, answer, files: stored, skipped, reads, recipeProposed: proposed };
}

export type { Portal };
