import { STEP_TYPES } from '../accounts/accounts.ts';

// The internal workflow definition (spec 7.3). Customers never see it: they see plan(),
// diagram() and changeSummary(), all plain English. Validation here is deterministic code;
// the model that drafts a definition never validates it.
export type StepType = (typeof STEP_TYPES)[number];
export const TRIGGERS = ['new_email', 'whatsapp_message', 'schedule', 'price_change', 'threshold_breach', 'manual'] as const;
export type TriggerType = (typeof TRIGGERS)[number];

export interface Step {
  id: string; type: StepType; label: string;
  inputs?: string[]; // ids of earlier steps; the previous step if absent
  connector?: string; // must be one the organisation has authorised
  params?: Record<string, unknown>; // internal; never shown
}
export interface Definition {
  name: string; summary: string;
  trigger: { type: TriggerType; label: string; connector?: string };
  steps: Step[];
}

// What validation needs to know about the organisation. flags: whatsapp, third_party_send.
export interface Context { connectors: string[]; flags: { whatsapp: boolean; third_party_send: boolean } }

const TRIGGER_WORDS: Record<TriggerType, string> = {
  new_email: 'a new email arrives', whatsapp_message: 'a WhatsApp message arrives', schedule: 'a set time comes round',
  price_change: 'a change in a supplier price is detected', threshold_breach: 'a limit you set is crossed', manual: 'you start it by hand',
};
// Plain names for the step kinds (the diagram and the plan use these, never the internal names).
export const KIND_WORDS: Record<StepType, string> = {
  extract: 'Read', lookup: 'Look up', compare: 'Compare', compute: 'Work out', draft: 'Draft',
  route: 'Decide where it goes', request_approval: 'Ask for approval', send: 'Send', update_record: 'Change a record',
  notify: 'Notify your team', log: 'Keep a record',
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
    let approved = false; // an approval step has come before
    input.steps.forEach((s: unknown, i) => {
      const where = `Step ${i + 1}`;
      if (!isObj(s) || !exactKeys(s, ['id', 'type', 'label', 'inputs', 'connector', 'params'], ['id', 'type', 'label'])) {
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
      if (type === 'request_approval') approved = true;
      if ((type === 'send' || type === 'update_record') && !approved) bad(`"${label}" ${type === 'send' ? 'sends something out' : 'changes a record'}, so a step that asks for approval must come before it.`);
      if (type === 'send' && !ctx.flags.third_party_send) bad(`"${label}" sends to someone outside your organisation. Sending is switched off in this early version.`);
      seen.push(s.id as string);
    });
  }
  return problems.length ? { ok: false, problems } : { ok: true, def: input as unknown as Definition };
}

// --- Customer views ------------------------------------------------------------------------

const labels = (d: Definition, ...ts: StepType[]) => d.steps.filter((s) => ts.includes(s.type)).map((s) => s.label);

export interface Plan {
  trigger: string; reads: string[]; works_out: string[]; changes: string[]; approvals: string[]; wont: string[]; text: string;
}

// The plan view (spec 7.1): when it starts, what it reads, what it changes, what needs approval,
// and what it will not do. Built from fixed wording plus the plain labels, so it never holds code.
export function plan(d: Definition): Plan {
  const has = (...ts: StepType[]) => d.steps.some((s) => ts.includes(s.type));
  const p = {
    trigger: `It starts when ${TRIGGER_WORDS[d.trigger.type]}: ${d.trigger.label}`,
    reads: labels(d, 'extract', 'lookup'),
    works_out: labels(d, 'compare', 'compute', 'draft', 'route'),
    changes: labels(d, 'update_record', 'send', 'notify'),
    approvals: labels(d, 'request_approval'),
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
    ...list('What it reads:', p.reads), ...list('What it works out:', p.works_out), ...list('What it changes:', p.changes),
    ...list('What needs your approval:', p.approvals), ...list('What it will not do:', p.wont),
  ].join('\n');
  return { ...p, text };
}

// Step view data: one node per step in plain words, and the links between them.
export function diagram(d: Definition) {
  const nodes = [
    { id: 'trigger', kind: 'Starts when', label: d.trigger.label, needs_approval: false },
    ...d.steps.map((s) => ({ id: s.id, kind: KIND_WORDS[s.type], label: s.label, needs_approval: s.type === 'request_approval' })),
  ];
  const edges = d.steps.flatMap((s, i) => (s.inputs?.length ? s.inputs : [i === 0 ? 'trigger' : d.steps[i - 1].id]).map((from) => ({ from, to: s.id })));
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
