import { createHash } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { getClient } from '../chat/clients.ts';
import { getCompany, type Company } from '../chat/company.ts';
import { AccountError } from '../accounts/accounts.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// A quote as a document (founder, 13 Nov 2026): what the client would be sent, ready to print or save as a PDF from the browser, with its filing code, the business's own details and
// the terms an admin typed. It has the client-facing numbers only: never a cost or a margin. Anyone who may see the client may open it; a quote not yet approved says so.
// The one line of script on this page opens the browser's print box (which can also save a PDF). Allowed by its hash, like the other page scripts.
export const PRINT_SCRIPT = "document.querySelectorAll('[data-print]').forEach(function(b){b.addEventListener('click',function(){print()})})";
export const PRINT_CSP_HASH = `'sha256-${createHash('sha256').update(PRINT_SCRIPT).digest('base64')}'`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
interface Line { item: string; sell: number; quantity: number; currency: string; unit: string | null }
export interface QuoteDoc { code: string | null; status: string; client: string; date: string; lines: Line[]; total: number; currency: string; company: Company }

export async function quoteDoc(a: Actor, id: string): Promise<QuoteDoc> {
  if (!UUID.test(id)) throw new AccountError('That quote does not exist.');
  const [q] = await a.dal.find<{ id: string; client_id: string; status: string; items: Line[] }>('quotes', { id });
  if (!q) throw new AccountError('That quote does not exist.');
  const client = await getClient(a, q.client_id); // refuses a client this person may not see
  const code = (await a.dal.find<{ code: string }>('filing_codes', { ref: `quote:${id}` }))[0]?.code ?? null;
  const at = (await a.dal.find<{ at: Date | string }>('audit_log', { action: q.status === 'approved' ? 'quote.approved' : 'quote.drafted', entity: `quote:${id}` }))[0]?.at;
  const lines = q.items.map((l) => ({ item: l.item, sell: Number(l.sell), quantity: Number(l.quantity), currency: l.currency, unit: l.unit }));
  return { code, status: q.status, client: client.name, date: at ? new Date(at).toISOString().slice(0, 10) : '', lines, total: lines.reduce((s, l) => s + l.sell * l.quantity, 0), currency: lines[0]?.currency ?? '', company: await getCompany(a) };
}

const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const para = (s: string) => esc(s).replace(/\n/g, '<br>');

export function quotePage(c: Ctx, d: QuoteDoc): string {
  const draft = d.status !== 'approved' && d.status !== 'sent';
  const body = `<article class="doc">`
    + (draft ? `<p class="banner" role="status">${esc(t(c.lang, 'quote.notApproved'))}</p>` : '')
    + `<header class="doc-head"><div>${d.company.name ? `<h1>${esc(d.company.name)}</h1>` : ''}${d.company.details ? `<p>${para(d.company.details)}</p>` : `<p class="muted noprint">${esc(t(c.lang, 'quote.noCompany'))}</p>`}</div>`
    + `<div class="doc-ref"><h2>${esc(t(c.lang, 'quote.title'))}</h2>${d.code ? `<p><strong class="code">${esc(d.code)}</strong></p>` : ''}${d.date ? `<p>${esc(d.date)}</p>` : ''}</div></header>`
    + `<p>${esc(t(c.lang, 'quote.for'))}: <strong>${esc(d.client)}</strong></p>`
    + `<table><thead><tr><th scope="col">${esc(t(c.lang, 'quote.item'))}</th><th scope="col">${esc(t(c.lang, 'quote.qty'))}</th><th scope="col">${esc(t(c.lang, 'quote.price'))}</th><th scope="col">${esc(t(c.lang, 'quote.amount'))}</th></tr></thead><tbody>`
    + d.lines.map((l) => `<tr><td>${esc(l.item)}</td><td>${esc(l.quantity)}${l.unit ? ` ${esc(l.unit)}` : ''}</td><td>${money(l.sell)} ${esc(l.currency)}</td><td>${money(l.sell * l.quantity)} ${esc(l.currency)}</td></tr>`).join('')
    + `</tbody><tfoot><tr><th scope="row" colspan="3">${esc(t(c.lang, 'quote.total'))}</th><td><strong>${money(d.total)} ${esc(d.currency)}</strong></td></tr></tfoot></table>`
    + (d.company.terms ? `<h3>${esc(t(c.lang, 'quote.terms'))}</h3><p>${para(d.company.terms)}</p>` : '')
    + `</article><p class="noprint"><button type="button" class="primary" data-print>${esc(t(c.lang, 'quote.print'))}</button></p><script>${PRINT_SCRIPT}</script>`;
  return page(c, d.code ?? t(c.lang, 'quote.title'), body, 'chat');
}
