import { STEP_TYPES } from '../accounts/accounts.ts';
import { agentsFor, AGENT_NAME, isAgent, type Agent } from '../agents/capabilities.ts';
import { connectorOf, INPUT_SOURCES, OUTPUT_CHANNELS, WHERE_WORDS } from './places.ts';

// The internal workflow definition (spec 7.3). Customers never see it: they see plan(),
// diagram() and changeSummary(), all plain English. Validation here is deterministic code;
// the model that drafts a definition never validates it.
export type StepType = (typeof STEP_TYPES)[number];
export const TRIGGERS = ['new_email', 'whatsapp_message', 'schedule', 'price_change', 'threshold_breach', 'manual'] as const;
export type TriggerType = (typeof TRIGGERS)[number];

// How a step gets done (Session 13D, spec 7.7). These are attributes of a step, not new kinds of step.
export const EXECUTIONS = ['automatic', 'assisted', 'manual'] as const;
export type Execution = (typeof EXECUTIONS)[number];
export const EVIDENCE_KINDS = ['reply_email', 'file', 'photo', 'confirmation_text', 'record_change'] as const;
export const EXECUTION_WORDS = { assisted: 'Prepared for you, you finish it', manual: 'You do this step' } as const;

export interface Step {
  id: string; type: StepType; label: string;
  agents?: Agent[]; // the helpers that handle this step, first one leads; the Builder coordinates them all
  execution?: Execution; owner?: 'admin' | 'employee'; due_in_hours?: number; evidence?: string[]; // who, by when, and what proves it

  inputs?: string[]; // ids of earlier steps; the previous step if absent
  source?: string; // where a Read or Look up step gets what it reads (agents/capabilities.ts INPUT_SOURCES)
  channel?: string; // where a Notify or Send step puts its result (OUTPUT_CHANNELS)
  connector?: string; // must be one the organisation has authorised
  params?: Record<string, unknown>; // internal; never shown
  // Flowchart steps. decision: 2 to 6 paths, each a plain condition and the later step it leads to. wait: pause. repeat: go back to an earlier step
  // after a pause, at most max_times, stopping early when `until` becomes true. subprocess: run another workflow by name and wait for it.
  branches?: { when: string; to: string }[];
  wait_minutes?: number; back_to?: string; every_minutes?: number; max_times?: number; until?: string; calls?: string;
}
export interface Definition {
  name: string; summary: string;
  trigger: { type: TriggerType; label: string; connector?: string };
  steps: Step[];
}

// What validation needs to know about the organisation. flags: whatsapp, third_party_send.
export interface Context { connectors: string[]; flags: { whatsapp: boolean; third_party_send: boolean }; workflows?: string[] }

const TRIGGER_WORDS: Record<TriggerType, string> = {
  new_email: 'a new email arrives', whatsapp_message: 'a WhatsApp message arrives', schedule: 'a set time comes round',
  price_change: 'a change in a supplier price is detected', threshold_breach: 'a limit you set is crossed', manual: 'you start it by hand',
};
// Plain names for the step kinds (the diagram and the plan use these, never the internal names).
export const KIND_WORDS: Record<StepType, string> = {
  extract: 'Read', lookup: 'Look up', compare: 'Compare', compute: 'Work out', draft: 'Draft',
  route: 'Decide where it goes', request_approval: 'Ask for approval', send: 'Send', update_record: 'Change a record',
  notify: 'Notify your team', log: 'Keep a record',
  decision: 'Choose a path', wait: 'Wait', repeat: 'Repeat', subprocess: 'Run another workflow', end: 'End here', note: 'Note',
};

// Text that customers read must be plain words: nothing that looks like code, a link or an internal name.
const CODE_LIKE = /[{}[\]`<>\\;|]|=>|\w\(\)|:\/\/|\/\/|\b[a-z0-9]+_[a-z0-9_]+\b/i;
export const plain = (v: unknown, max = 200): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !CODE_LIKE.test(v);
const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];

// When a request needs something that is not available, suggest the nearest thing that is.
const NEAREST: [RegExp, StepType[]][] = [
  [/\b(code|script|function|eval|exec|shell|sql|python|program|macro)\b/, ['compute']],
  [/\b(http|api|webhook|fetch|scrape|download|call|connect|import)\b/, ['lookup', 'extract']],
  [/\b(pay|payment|transfer|charge|refund|purchase|buy|invoice|bank)\b/, ['draft', 'request_approval']],
  [/\b(email|mail|message|sms|whatsapp|post|publish|reply|text|tweet)\b/, ['draft', 'send']],
  [/\b(delete|remove|write|save|set|modify|edit|create|insert|update|file)\b/, ['update_record']],
  [/\b(if|else|branch|switch|condition|loop|repeat|wait|delay|sleep|decide)\b/, ['compare', 'route']],
];
const kinds = (ts: StepType[]) => ts.map((t) => KIND_WORDS[t]).join(' or ');
function unavailable(stepLabel: string, type: unknown): string {
  const words = String(type).toLowerCase().replace(/[^a-z]+/g, ' ');
  const near = NEAREST.find(([re]) => re.test(words))?.[1];
  return `The step "${stepLabel}" asks for something workflows cannot do.`
    + (near ? ` The nearest thing that is allowed is: ${kinds(near)}.` : '')
    + ` Every workflow is made only from these kinds of step: ${Object.values(KIND_WORDS).join(', ')}.`;
}

const exactKeys = (o: object, allowed: string[], required: string[]) =>
  Object.keys(o).every((k) => allowed.includes(k)) && required.every((k) => k in o);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// The paths through a workflow. A decision leads only to later steps and a repeat goes back only to an earlier one, so the only loops are
// repeats, and every repeat has a limit. Whatever path a run takes, an approval comes before anything that sends or changes a record.
const next = (steps: Step[], i: number): number[] => {
  const s = steps[i], at = (id: string) => steps.findIndex((x) => x.id === id);
  if (s.type === 'end') return [];
  if (s.type === 'decision') return (s.branches ?? []).map((b) => at(b.to));
  if (s.type === 'repeat') return [at(s.back_to ?? ''), ...(i + 1 < steps.length ? [i + 1] : [])];
  return i + 1 < steps.length ? [i + 1] : [];
};
function graphProblems(steps: Step[]): string[] {
  const out: string[] = [], at = (id: string) => steps.findIndex((x) => x.id === id);
  steps.forEach((s, i) => {
    for (const b of s.type === 'decision' ? s.branches ?? [] : []) { const t = at(b.to); if (t <= i) out.push(`"${s.label}" leads to a step that does not come after it. A path can only go forward; use a repeat to go back.`); }
    if (s.type === 'repeat') { const t = at(s.back_to ?? ''); if (t < 0 || t > i) out.push(`"${s.label}" goes back to a step that does not come before it.`); }
  });
  if (out.length) return out;
  const reach = (stop: (i: number) => boolean) => { const seen = new Set<number>(), todo = [0]; while (todo.length) { const i = todo.pop()!; if (seen.has(i)) continue; seen.add(i); if (!stop(i)) todo.push(...next(steps, i)); } return seen; };
  const all = reach(() => false);
  steps.forEach((s, i) => { if (!all.has(i) && s.type !== 'note') out.push(`"${s.label}" is never reached by any path.`); });
  const open = reach((i) => steps[i].type === 'request_approval'); // reached without passing an approval
  steps.forEach((s, i) => { if (open.has(i) && (s.type === 'send' || s.type === 'update_record')) out.push(`"${s.label}" ${s.type === 'send' ? 'sends something out' : 'changes a record'}, so a step that asks for approval must come before it on every path.`); });
  return out;
}

export type Validation = { ok: true; def: Definition } | { ok: false; problems: string[] };

export function validateDefinition(input: unknown, ctx: Context): Validation {
  const problems: string[] = [];
  const bad = (m: string) => { problems.push(m); };
  if (!isObj(input) || !exactKeys(input, ['name', 'summary', 'trigger', 'steps'], ['name', 'summary', 'trigger', 'steps'])) {
    return { ok: false, problems: ['The workflow is missing a part or has a part that is not allowed. It needs a name, a summary, a trigger and steps.'] };
  }
  if (!plain(input.name, 80)) bad('The workflow needs a short name in plain words.');
  if (!plain(input.summary, 400)) bad('The workflow needs a one-line summary in plain words.');

  const t = input.trigger;
  if (!isObj(t) || !exactKeys(t, ['type', 'label', 'connector'], ['type', 'label'])) bad('The trigger needs a type and a label.');
  else {
    if (!(TRIGGERS as readonly string[]).includes(t.type as string)) bad('That way of starting a workflow is not available. It can start from: ' + Object.values(TRIGGER_WORDS).join(', ') + '.');
    else if (t.type === 'whatsapp_message' && !ctx.flags.whatsapp) bad('Starting from WhatsApp messages is switched off in this early version.');
    if (!plain(t.label)) bad('The trigger needs a label in plain words.');
    if (t.connector !== undefined && !ctx.connectors.includes(t.connector as string)) bad('The trigger uses a connection your organisation has not authorised.');
  }

  if (!Array.isArray(input.steps) || input.steps.length === 0) bad('The workflow needs at least one step.');
  else {
    const seen: string[] = [];
    input.steps.forEach((s: unknown, i) => {
      const where = `Step ${i + 1}`;
      if (!isObj(s) || !exactKeys(s, ['id', 'type', 'label', 'inputs', 'connector', 'source', 'channel', 'params', 'branches', 'wait_minutes', 'back_to', 'every_minutes', 'max_times', 'until', 'calls', 'agents', 'execution', 'owner', 'due_in_hours', 'evidence'], ['id', 'type', 'label'])) {
        return bad(`${where} is missing a part or has a part that is not allowed.`);
      }
      const label = plain(s.label) ? s.label : where;
      if (!plain(s.label)) bad(`${where} needs a label in plain words (no code, links or internal names).`);
      if (typeof s.id !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(s.id) || seen.includes(s.id)) bad(`${where} needs its own short id.`);
      if (!(STEP_TYPES as readonly string[]).includes(s.type as string)) return bad(unavailable(label, s.type));
      const type = s.type as StepType;
      if (s.inputs !== undefined && (!Array.isArray(s.inputs) || s.inputs.some((x) => !seen.includes(x as string)))) {
        bad(`"${label}" uses the result of a step that does not come before it.`);
      }
      if (s.connector !== undefined && !ctx.connectors.includes(s.connector as string)) bad(`"${label}" uses a connection your organisation has not authorised.`);
      if (s.params !== undefined && (!isObj(s.params) || strings(s.params).some((x) => CODE_LIKE.test(x)))) bad(`"${label}" has settings that look like code, which workflows cannot contain.`);
      // An approval is one admin's decision. A step that promises two or more people must approve is refused rather than drawn as if it held.
      if (type === 'request_approval' && plain(s.label) && /\b(2|two|both|three|3|dual|double|several|multiple|committee)\b[^.]*\b(approv|manager|director|signator|sign[- ]?off|sign)/i.test(s.label as string)) {
        bad(`"${label}" asks for more than one person to approve. An approval here is decided by one admin; reword it, and keep who else should be consulted in a separate Notify or Note step.`);
      }
      // Flowchart steps carry their own fields, and only they do.
      const owns: Record<string, StepType[]> = { branches: ['decision'], wait_minutes: ['wait'], back_to: ['repeat'], every_minutes: ['repeat'], max_times: ['repeat'], until: ['repeat'], calls: ['subprocess'] };
      for (const [k, ts] of Object.entries(owns)) if (s[k] !== undefined && !ts.includes(type)) bad(`"${label}" has a setting that only a ${KIND_WORDS[ts[0]]} step has.`);
      const mins = (v: unknown, max = 43200) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;
      if (type === 'decision') {
        const b = s.branches;
        if (!Array.isArray(b) || b.length < 2 || b.length > 6 || b.some((x) => !isObj(x) || !exactKeys(x, ['when', 'to'], ['when', 'to']) || !plain(x.when, 120) || typeof x.to !== 'string')) bad(`"${label}" needs two to six paths, each with a plain condition and the step it leads to.`);
      }
      if (type === 'wait' && !mins(s.wait_minutes)) bad(`"${label}" needs a time to wait between 1 minute and 30 days.`);
      if (type === 'repeat') {
        if (typeof s.back_to !== 'string') bad(`"${label}" needs the earlier step to go back to.`);
        if (!mins(s.every_minutes)) bad(`"${label}" needs a gap between repeats of 1 minute to 30 days.`);
        if (!mins(s.max_times, 50)) bad(`"${label}" needs a limit on how many times it repeats (1 to 50). A repeat with no limit is not allowed.`);
        if (s.until !== undefined && !plain(s.until)) bad(`"${label}" needs the condition to stop on, in plain words.`);
      }
      if (type === 'subprocess') {
        if (!plain(s.calls, 80)) bad(`"${label}" needs the name of the workflow it runs.`);
        else if (ctx.workflows && !ctx.workflows.includes(s.calls as string)) bad(`"${label}" runs a workflow called "${s.calls}", which does not exist.`);
      }
      // Where a step reads from and writes to must be somewhere the platform can really reach.
      const list = (xs: readonly string[]) => xs.map((x) => WHERE_WORDS[x]).join('; ');
      if (s.source !== undefined) {
        const ok = INPUT_SOURCES[type];
        if (!ok) bad(`"${label}" cannot name where it reads from. Only Read and Look up steps do.`);
        else if (typeof s.source !== 'string' || !ok.includes(s.source)) bad(`"${label}" reads from somewhere the platform cannot reach.${/search/i.test(String(s.source)) ? ' Searching the web is not available yet.' : ''} This kind of step can read from: ${list(ok)}.`);
      }
      if (s.channel !== undefined) {
        const ok = OUTPUT_CHANNELS[type];
        if (!ok) bad(`"${label}" cannot name where its result goes. Only Notify and Send steps do.`);
        else if (typeof s.channel !== 'string' || !ok.includes(s.channel)) bad(`"${label}" would put its result somewhere the platform cannot reach (no phone calls, text messages or social media). This kind of step can use: ${list(ok)}.`);
        else if (s.channel === 'whatsapp' && !ctx.flags.whatsapp) bad(`"${label}" uses WhatsApp, which is switched off in this early version.`);
      }
      // Every step has a helper, and the helper named must be able to do that kind of step.
      if (!agentsFor({ type, connector: connectorOf(s as { connector?: string; source?: string }) }).length) bad(`"${label}" needs something none of your helpers can do yet.`);
      if (s.agents !== undefined) {
        if (!Array.isArray(s.agents) || !s.agents.length || s.agents.length > 3 || new Set(s.agents).size !== s.agents.length || s.agents.some((x) => !isAgent(x))) bad(`"${label}" names a helper that does not exist.`);
        else { const can = agentsFor({ type, connector: connectorOf(s as { connector?: string; source?: string }) }); const no = (s.agents as Agent[]).find((x) => !can.includes(x)); if (no) bad(`"${label}" is given to the ${AGENT_NAME[no]}, which cannot do that kind of step.`); }
      }
      if (s.execution !== undefined && !(EXECUTIONS as readonly string[]).includes(s.execution as string)) bad(`"${label}" has a way of being done that is not available.`);
      if (s.owner !== undefined && s.owner !== 'admin' && s.owner !== 'employee') bad(`"${label}" can only be done by an admin or an employee.`);
      if (s.due_in_hours !== undefined && (!Number.isInteger(s.due_in_hours) || (s.due_in_hours as number) < 1 || (s.due_in_hours as number) > 720)) bad(`"${label}" needs a time limit between 1 hour and 30 days.`);
      if (s.evidence !== undefined && (!Array.isArray(s.evidence) || s.evidence.some((x) => !(EVIDENCE_KINDS as readonly string[]).includes(x as string)))) bad(`"${label}" asks for a kind of proof that is not available.`);
      if ((s.execution === 'assisted' || s.execution === 'manual') && !(Array.isArray(s.evidence) && s.evidence.length)) bad(`"${label}" is done by a person, so it needs the proof that shows it was done.`);
      if (type === 'send' && !ctx.flags.third_party_send) bad(`"${label}" sends to someone outside your organisation. Sending is switched off in this early version.`);
      seen.push(s.id as string);
    });
    if (!problems.length) graphProblems(input.steps as Step[]).forEach(bad);
  }
  return problems.length ? { ok: false, problems } : { ok: true, def: input as unknown as Definition };
}

// --- Customer views ------------------------------------------------------------------------

const span = (m: number) => m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} minute${m === 1 ? '' : 's'}`;
// What a flowchart step does, in a plain sentence. `n` is the number a step is shown with.
export function flowNotes(d: Definition, s: Step): string[] {
  const n = (id: string) => d.steps.findIndex((x) => x.id === id) + 1;
  if (s.type === 'decision') return (s.branches ?? []).map((b) => `If ${b.when}, go to step ${n(b.to)}.`);
  if (s.type === 'wait') return [`Waits ${span(s.wait_minutes ?? 0)}, then carries on.`];
  if (s.type === 'repeat') return [`Waits ${span(s.every_minutes ?? 0)}, then goes back to step ${n(s.back_to ?? '')}, at most ${s.max_times} times${s.until ? `, and stops repeating once ${s.until}` : ''}. If it is still not so after the last time, a person is asked.`];
  if (s.type === 'subprocess') return [`Runs the workflow "${s.calls}" and waits for it to finish.`];
  if (s.type === 'end') return ['The workflow stops here.'];
  return [];
}

const labels = (d: Definition, ...ts: StepType[]) => d.steps.filter((s) => ts.includes(s.type)).map((s) => s.label);

const where = (d: Definition, key: 'source' | 'channel', ...ts: StepType[]) => d.steps.filter((s) => ts.includes(s.type)).map((s) => s[key] ? `${s.label} (${WHERE_WORDS[s[key]!] ?? s[key]})` : s.label);

export interface Plan {
  trigger: string; flow: string[]; reads: string[]; works_out: string[]; changes: string[]; approvals: string[]; you: string[]; who: string[]; wont: string[]; text: string;
}

// The plan view (spec 7.1): when it starts, what it reads, what it changes, what needs approval,
// and what it will not do. Built from fixed wording plus the plain labels, so it never holds code.
export function plan(d: Definition): Plan {
  const has = (...ts: StepType[]) => d.steps.some((s) => ts.includes(s.type));
  const p = {
    trigger: `It starts when ${TRIGGER_WORDS[d.trigger.type]}: ${d.trigger.label}`,
    reads: where(d, 'source', 'extract', 'lookup'),
    works_out: labels(d, 'compare', 'compute', 'draft', 'route', 'decision', 'subprocess'),
    flow: d.steps.flatMap((s, i) => flowNotes(d, s).map((x) => `Step ${i + 1}, ${s.label}: ${x}`)),
    changes: where(d, 'channel', 'update_record', 'send', 'notify'),
    approvals: labels(d, 'request_approval'),
    who: d.steps.filter((s) => s.agents?.length).map((s) => `${s.label}: ${s.agents!.map((a) => AGENT_NAME[a]).join(' and ')}`),
    you: d.steps.filter((s) => s.execution === 'assisted' || s.execution === 'manual').map((s) => `${s.label} (${EXECUTION_WORDS[s.execution as 'assisted' | 'manual'].toLowerCase()})`),
    wont: [
      'Run for real until you have tested it and approved turning it on.',
      'Change anything or contact anyone while it is in practice mode. New workflows start in practice mode.',
      'Go ahead with a change or a message without your approval.',
      ...(has('send') ? [] : ['Send messages to anyone outside your organisation.']),
      ...(has('update_record') ? [] : ['Change any saved record.']),
    ],
  };
  const list = (title: string, xs: string[]) => (xs.length ? [`${title}`, ...xs.map((x) => `- ${x}`)] : [`${title} Nothing.`]);
  const text = [
    d.summary, '', p.trigger, '',
    ...(p.flow.length ? list('How it flows:', p.flow) : []), ...list('What it reads:', p.reads), ...list('What it works out:', p.works_out), ...list('What it changes:', p.changes),
    ...list('What needs your approval:', p.approvals), ...(p.who.length ? list('Who does what:', p.who) : []), ...(p.you.length ? list('What you do yourself:', p.you) : []), ...list('What it will not do:', p.wont),
  ].join('\n');
  return { ...p, text };
}

// Step view data: one node per step in plain words, and the links between them.
export function diagram(d: Definition) {
  const nodes = [
    { id: 'trigger', kind: 'Starts when', label: d.trigger.label, needs_approval: false, by: null as string | null, notes: [] as string[] },
    ...d.steps.map((s) => ({ id: s.id, kind: s.execution === 'assisted' || s.execution === 'manual' ? EXECUTION_WORDS[s.execution] : KIND_WORDS[s.type], label: s.label, needs_approval: s.type === 'request_approval', by: s.agents?.length ? s.agents.map((a) => AGENT_NAME[a]).join(' and ') : null as string | null, notes: flowNotes(d, s) })),
  ];
  const edges = d.steps.flatMap((s, i) => (s.inputs?.length ? s.inputs : [i === 0 ? 'trigger' : d.steps[i - 1].id]).filter((from) => !['decision', 'end'].includes(d.steps.find((x) => x.id === from)?.type ?? '')).map((from) => ({ from, to: s.id })))
    .concat(d.steps.flatMap((s) => (s.type === 'decision' ? (s.branches ?? []).map((b) => ({ from: s.id, to: b.to })) : s.type === 'repeat' ? [{ from: s.id, to: s.back_to! }] : [])));
  return { nodes, edges };
}

// What changed between two versions, in plain words, for the re-approval screen (spec 7.1 step 7).
export function changeSummary(before: Definition, after: Definition): string[] {
  const out: string[] = [];
  if (before.trigger.type !== after.trigger.type || before.trigger.label !== after.trigger.label) {
    out.push(`It now starts when ${TRIGGER_WORDS[after.trigger.type]}: ${after.trigger.label}`);
  }
  const old = new Map(before.steps.map((s) => [s.id, s]));
  const now = new Set(after.steps.map((s) => s.id));
  for (const s of after.steps) {
    const o = old.get(s.id);
    if (!o) out.push(`Adds a step: ${KIND_WORDS[s.type]} - ${s.label}`);
    else if (o.type !== s.type || o.label !== s.label) out.push(`Changes a step from "${KIND_WORDS[o.type]} - ${o.label}" to "${KIND_WORDS[s.type]} - ${s.label}"`);
  }
  for (const s of before.steps) if (!now.has(s.id)) out.push(`Removes a step: ${KIND_WORDS[s.type]} - ${s.label}`);
  return out.length ? out : ['Nothing it does has changed.'];
}
