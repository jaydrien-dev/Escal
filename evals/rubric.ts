import rubric from './rubric.json' with { type: 'json' };

// Human labels for generated outputs (see human-label-template.json). Nothing here grades an output:
// it checks that a person's label sheet is complete and counts the answers.

export interface Label { output_id: string; output_type: string; labelled_by: string; labelled_at: string; answers: Record<string, string>; notes?: string }
type Output = { criteria: { id: string; critical: boolean }[] };
const outputs = rubric.outputs as Record<string, Output>;

// Problems with a label sheet; empty means it can be counted.
export function validateLabel(l: Label): string[] {
  const o = outputs[l.output_type];
  if (!o) return [`unknown output type ${l.output_type}`];
  const errs: string[] = [];
  if (!l.output_id?.trim()) errs.push('no output_id');
  if (!l.labelled_by?.trim()) errs.push('no human labeller named');
  else if (/\b(llm|model|claude|gpt|ai|bot)\b/i.test(l.labelled_by)) errs.push('a model cannot be the labeller');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.labelled_at ?? '')) errs.push('labelled_at must be YYYY-MM-DD');
  for (const c of o.criteria) if (!rubric.answers.includes(l.answers?.[c.id])) errs.push(`no answer for ${c.id}`);
  for (const k of Object.keys(l.answers ?? {})) if (!o.criteria.some((c) => c.id === k)) errs.push(`unknown criterion ${k}`);
  return errs;
}

// Per output type and criterion: passes, fails, and the pass rate. Also how many outputs failed a critical criterion.
export function summarise(labels: Label[]) {
  const out: Record<string, { labelled: number; criticalFailures: number; criteria: Record<string, { pass: number; fail: number; passRate: number | null }> }> = {};
  for (const l of labels) {
    const errs = validateLabel(l);
    if (errs.length) throw new Error(`${l.output_id || 'label'}: ${errs.join('; ')}`);
    const s = (out[l.output_type] ??= { labelled: 0, criticalFailures: 0, criteria: {} });
    s.labelled++;
    let crit = false;
    for (const c of outputs[l.output_type].criteria) {
      const a = l.answers[c.id], r = (s.criteria[c.id] ??= { pass: 0, fail: 0, passRate: null });
      if (a === 'pass') r.pass++;
      if (a === 'fail') { r.fail++; if (c.critical) crit = true; }
      r.passRate = r.pass + r.fail ? r.pass / (r.pass + r.fail) : null;
    }
    if (crit) s.criticalFailures++;
  }
  return out;
}
