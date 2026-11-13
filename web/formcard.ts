import { RANGE_WORDS, type FormField, type FormRequest } from '../chat/forms.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The form card (founder, 13 Nov 2026): a helper's question drawn as a small card that sits over the bottom of the chat (or in the Inbox), never the whole page. The body
// scrolls when there are many fields; the foot is always in sight: "remember" on the left, "Done" on the right. Fields are drawn to fit what is asked: boxes for text, a
// date picker for a date, tap-to-choose chips for a few options, yes/no chips. A secret field is a password box and is never prefilled.
const L = (c: Ctx, k: string, v: Record<string, string | number> = {}) => esc(t(c.lang, k, v));

function field(c: Ctx, f: FormField): string {
  const name = `f_${esc(f.key)}`, id = `${name}_${Math.random().toString(36).slice(2, 7)}`, req = f.required === false ? '' : ' required', hint = f.hint ? `<small class="muted">${esc(f.hint)}</small>` : '';
  if (f.type === 'choice' && f.options && f.options.length <= 5) {
    return `<fieldset class="f"><legend>${esc(f.label)}</legend><div class="chips">${f.options.map((o, i) => `<label><input type="radio" name="${name}" value="${esc(o)}"${i === 0 && req ? ' required' : ''}${f.value === o ? ' checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div></fieldset>${hint}`;
  }
  if (f.type === 'range') {
    return `<fieldset class="f"><legend>${esc(f.label)}</legend><div class="chips">${RANGE_WORDS.map((o) => `<label><input type="radio" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join('')}</div></fieldset>`
      + `<div class="rangepick"><label class="f" for="${id}a">${L(c, 'forms.orPick')}</label><input id="${id}a" name="${name}__from" type="date"> <input name="${name}__to" type="date" aria-label="${L(c, 'forms.to')}"></div>${hint}`;
  }
  if (f.type === 'yesno') return `<fieldset class="f"><legend>${esc(f.label)}</legend><div class="chips">${['yes', 'no'].map((o) => `<label><input type="radio" name="${name}" value="${o}"${f.value === o ? ' checked' : ''}><span>${L(c, `forms.${o}`)}</span></label>`).join('')}</div></fieldset>${hint}`;
  if (f.type === 'file') return `<label class="f" for="${id}">${esc(f.label)}</label><div class="dropzone"><input id="${id}" name="${name}" type="file"${req}><span class="muted">${L(c, 'forms.dropHint')}</span></div>${hint}`;
  const input = f.type === 'choice' ? `<select id="${id}" name="${name}"${req}>${(f.options ?? []).map((o) => `<option${f.value === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
    : f.type === 'password' ? `<input id="${id}" name="${name}" type="password" autocomplete="new-password"${req}>`
    : f.type === 'code' ? `<input id="${id}" name="${name}" type="text" inputmode="text" autocomplete="one-time-code" maxlength="16"${req}>`
    : f.type === 'date' ? `<input id="${id}" name="${name}" type="date"${f.value ? ` value="${esc(f.value)}"` : ''}${req}>`
    : f.type === 'number' ? `<input id="${id}" name="${name}" type="number" step="any"${f.value ? ` value="${esc(f.value)}"` : ''}${req}>`
    : `<input id="${id}" name="${name}" type="text" maxlength="200" autocomplete="off"${f.value ? ` value="${esc(f.value)}"` : ''}${req}>`;
  return `<label class="f" for="${id}">${esc(f.label)}</label>${input}${hint}`;
}

function table(tb: FormRequest['spec']['table']): string {
  if (!tb) return '';
  return `<div class="tablewrap"><table class="compare"><thead><tr>${tb.head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${tb.rows.map((r) => `<tr>${r.map((cell, i) => (i === 0 ? `<th scope="row">${esc(cell)}</th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function formCards(c: Ctx, forms: FormRequest[]): string {
  return forms.map((r) => `<form class="formcard" method="post"${r.spec.fields.some((f) => f.type === 'file') ? ' enctype="multipart/form-data"' : ''} action="/chat/t/${esc(r.thread_id ?? '')}/form/${esc(r.id)}/done" autocomplete="off" role="dialog" aria-label="${esc(r.spec.title)}">`
    + `<div class="formcard-head"><strong>${esc(r.spec.title)}</strong><button type="submit" formaction="/chat/t/${esc(r.thread_id ?? '')}/form/${esc(r.id)}/no" formnovalidate class="quiet">${L(c, 'forms.notNow')}</button></div>`
    + `<div class="formcard-body">${r.spec.intro ? `<p class="muted">${esc(r.spec.intro)}</p>` : ''}${r.spec.takeover ? `<p><a class="btn primary" href="/chat/t/${esc(r.thread_id ?? '')}/takeover/${esc(r.id)}" target="_blank" rel="noopener">${L(c, 'forms.openView')}</a></p><p class="muted">${L(c, 'forms.viewNote')}</p>` : ''}${r.spec.preview ? `<ul class="previewlines">${r.spec.preview.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}${table(r.spec.table)}${r.spec.fields.map((f) => field(c, f)).join('')}</div>`
    + `<div class="formcard-foot">${r.spec.remember ? `<label class="remember"><input type="checkbox" name="remember" value="1"> ${esc(r.spec.remember)}</label>` : '<span></span>'}<button class="primary">${r.spec.takeover ? L(c, 'forms.handBack') : r.spec.preview ? esc(r.spec.preview.doLabel ?? t(c.lang, 'forms.doIt')) : L(c, 'forms.done')}</button></div></form>`).join('');
}
