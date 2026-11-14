import { esc } from './pages.ts';

// Richer helper messages (founder, 10 Nov 2026): tables, lists, bold, step diagrams and choices, like other chat assistants. The helper writes
// a small, plain markup (see FORMAT in agents/brief.ts); this turns it into HTML. Everything is escaped first, so a message can never carry
// HTML or a script, and without this a message is still readable text. A choice is only a quick way to type a reply: pressing it sends that
// text as the person's own message, which Jev routes like any other. Nothing here runs, sends or approves anything.
// [words](/a/path): a link inside this site only (it must start with one slash, never two, and holds no scheme), so a message can point at a page but never at another site.
const inline = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\[([^\]]{1,80})\]\((\/(?!\/)[A-Za-z0-9/_.~%-]*)\)/g, '<a href="$2">$1</a>');
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
const MAX_ROWS = 60, MAX_OPTIONS = 8;

function table(lines: string[]): string {
  const [head, , ...rows] = lines;
  const th = cells(head);
  return `<div class="rtable"><table><thead><tr>${th.map((x) => `<th scope="col">${inline(x)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, MAX_ROWS).map((r) => `<tr>${th.map((_, i) => `<td>${inline(cells(r)[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// "A -> B -> C": each line is one row of boxes joined by arrows.
const flow = (lines: string[]) => `<div class="rflow">${lines.filter((l) => l.includes('->')).slice(0, 20).map((l) => `<p class="rflow-row">${l.split('->').map((n) => `<span class="rnode">${inline(n.trim())}</span>`).join('<span class="rarrow" aria-hidden="true">→</span>')}</p>`).join('')}</div>`;

function choices(lines: string[], multi: boolean, action: string, send: string): string {
  const opts = lines.filter((l) => /^\s*[-*]\s+/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, '').trim().slice(0, 80)).filter(Boolean).slice(0, MAX_OPTIONS);
  const q = lines.find((l) => !/^\s*[-*]\s+/.test(l) && l.trim())?.trim() ?? '';
  if (opts.length < 2) return `<p class="msg-text">${inline(q)}</p>`;
  const ask = q ? `<p class="rq">${inline(q)}</p>` : '';
  if (multi) return `<form class="rchoice" method="post" action="${esc(action)}">${ask}<input type="hidden" name="q" value="${esc(q)}">${opts.map((o) => `<label class="rpick"><input type="checkbox" name="pick" value="${esc(o)}"> ${inline(o)}</label>`).join('')}<button class="primary">${esc(send)}</button></form>`;
  return `<div class="rchoice">${ask}<div class="actions">${opts.map((o) => `<form method="post" action="${esc(action)}" class="inline"><button name="text" value="${esc(o)}">${inline(o)}</button></form>`).join('')}</div></div>`;
}

// `action` is where a chosen reply is posted (the chat's own send route); `send` is the word for the submit button.
export function richText(content: string, action: string, send: string): string {
  const lines = content.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  const para: string[] = [];
  const flush = () => { if (para.length) out.push(`<p class="msg-text">${para.map(inline).join('<br>')}</p>`); para.length = 0; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = l.match(/^\s*```\s*(\w*)\s*(\w*)\s*$/);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      const kind = fence[1].toLowerCase();
      out.push(kind === 'choices' ? choices(body, fence[2].toLowerCase() === 'multi', action, send) : kind === 'flow' ? flow(body) : `<pre class="msg-text">${esc(body.join('\n'))}</pre>`);
      continue;
    }
    if (/^\s*\|/.test(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      flush();
      const rows = [l, lines[i + 1]];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i]);
      i--; out.push(table(rows)); continue;
    }
    const li = l.match(/^\s*([-*]|\d+[.)])\s+(.*)$/);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]), items: string[] = [];
      for (; i < lines.length; i++) { const m = lines[i].match(/^\s*([-*]|\d+[.)])\s+(.*)$/); if (!m || /\d/.test(m[1]) !== ordered) break; items.push(m[2]); }
      i--; out.push(`<${ordered ? 'ol' : 'ul'} class="rlist">${items.map((x) => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
    }
    const h = l.match(/^#{1,3}\s+(.*)$/);
    if (h) { flush(); out.push(`<p class="msg-text"><strong>${inline(h[1])}</strong></p>`); continue; }
    if (!l.trim()) { flush(); continue; }
    para.push(l);
  }
  flush();
  return out.join('');
}
