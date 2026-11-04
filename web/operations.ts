import type { Actor } from '../accounts/accounts.ts';
import { AGENT_NAME, AGENTS, pausedAgents } from '../agents/core.ts';
import { listConnections } from '../integrations/integrations.ts';
import { t } from './i18n.ts';
import { esc, human, page, type Ctx } from './pages.ts';

// Operations: what the business is made of and what is working right now. Everything shown is read from real records
// when the page loads (no background polling). The lines show how work flows; they move only where both ends are active.
export type State = 'working' | 'waiting' | 'ready' | 'off' | 'problem';
export interface OpsNode { id: string; label: string; state: State; detail: string }
export interface OpsView { columns: { key: string; nodes: OpsNode[] }[] }

const pendingBy = (rows: { created_by?: string | null; workflow_id?: string | null }[], key: 'created_by' | 'workflow_id', v: string) => rows.filter((r) => r[key] === v).length;

export async function operationsView(a: Actor, c: Ctx): Promise<OpsView> {
  const L = (k: string, p?: Record<string, string | number>) => t(c.lang, k, p);
  const pending = await a.dal.find<{ created_by: string | null; workflow_id: string | null }>('approvals', { status: 'pending' });
  const paused = await pausedAgents(a);
  const agentRows = [...AGENTS, 'observer' as const];

  const inputs: OpsNode[] = (await listConnections(a.dal)).map((x) => ({
    id: `conn-${x.id}`, label: human(x.provider), state: x.status === 'connected' ? 'working' : x.status === 'error' ? 'problem' : 'off', detail: L(`ops.d.conn.${x.status}`),
  }));
  inputs.push({ id: 'uploads', label: L('ops.uploads'), state: 'ready', detail: L('ops.d.uploads') });

  const agents: OpsNode[] = agentRows.map((k) => {
    const waiting = k === 'observer' ? 0 : pendingBy(pending, 'created_by', `agent:${k}`);
    const state: State = paused.includes(k) ? 'off' : waiting ? 'waiting' : 'ready';
    return { id: `agent-${k}`, label: L(`ops.a.${k}`), state, detail: state === 'off' ? L('ops.d.paused') : waiting ? L('ops.d.waiting', { n: waiting }) : L('ops.d.ready') };
  });

  const agentWf = new Set<string>(Object.values(AGENT_NAME));
  const workflows: OpsNode[] = (await a.dal.find<{ id: string; name: string; active_version_id: string | null; dry_run: boolean }>('workflows'))
    .filter((w) => !agentWf.has(w.name))
    .map((w) => {
      const waiting = pendingBy(pending, 'workflow_id', w.id);
      const state: State = !w.active_version_id ? 'off' : waiting ? 'waiting' : w.dry_run ? 'ready' : 'working';
      return { id: `wf-${w.id}`, label: w.name, state, detail: !w.active_version_id ? L('ops.d.wfOff') : waiting ? L('ops.d.wfWaiting', { n: waiting }) : L(w.dry_run ? 'ops.d.wfPractice' : 'ops.d.wfLive') };
    });

  const items = await a.dal.find<{ type: string; status: string }>('memory_items');
  const docs = await a.dal.find('source_documents');
  const inboxOpen = (await a.dal.find('inbox_items', { status: 'open' })).length;
  const queue = pending.length + inboxOpen;
  const proposed = items.filter((i) => i.status === 'proposed').length;
  const core: OpsNode[] = [
    { id: 'queue', label: L('ops.queue'), state: queue ? 'waiting' : 'ready', detail: L('ops.d.queue', { n: queue }) },
    { id: 'memory', label: L('ops.memory'), state: proposed ? 'waiting' : 'working', detail: L('ops.d.memory', { n: items.filter((i) => i.status === 'current').length, m: proposed }) },
    { id: 'docs', label: L('ops.documents'), state: 'working', detail: L('ops.d.documents', { n: docs.length }) },
    // Jev reads its key from the environment; without it every typed decision goes to a person (CLAUDE.md).
    { id: 'jev', label: L('ops.jev'), state: process.env.TYPESAFE_API_KEY ? 'working' : 'problem', detail: L(process.env.TYPESAFE_API_KEY ? 'ops.d.jevOn' : 'ops.d.jevOff') },
    { id: 'audit', label: L('ops.audit'), state: 'working', detail: L('ops.d.audit') },
  ];
  return { columns: [{ key: 'inputs', nodes: inputs }, { key: 'agents', nodes: agents }, { key: 'workflows', nodes: workflows }, { key: 'core', nodes: core }] };
}

// --- drawing -----------------------------------------------------------------------------------
const W = 1000, NODE_W = 200, NODE_H = 52, GAP = 14, TOP = 34, COL_X = [10, 270, 530, 790];
const active = (s: State) => s === 'working' || s === 'waiting';
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function diagram(c: Ctx, v: OpsView): string {
  const rows = Math.max(...v.columns.map((x) => Math.max(1, x.nodes.length)));
  const H = TOP + rows * (NODE_H + GAP);
  const y = (i: number) => TOP + i * (NODE_H + GAP) + NODE_H / 2;
  let n = 0, out = '';
  v.columns.forEach((col, ci) => {
    out += `<text class="ops-col" x="${COL_X[ci]}" y="20">${esc(t(c.lang, `ops.col.${col.key}`))}</text>`;
    const bus = COL_X[ci] + NODE_W + (COL_X[1] - COL_X[0] - NODE_W) / 2;
    const next = v.columns[ci + 1];
    if (next && col.nodes.length && next.nodes.length) {
      const ys = [...col.nodes.map((_, i) => y(i)), ...next.nodes.map((_, i) => y(i))];
      const line = (d: string, on: boolean) => `<path class="ops-edge${on ? ' flow' : ''}" d="${d}"/>`;
      out += line(`M${bus} ${Math.min(...ys)}V${Math.max(...ys)}`, col.nodes.some((x) => active(x.state)) && next.nodes.some((x) => active(x.state)));
      col.nodes.forEach((nd, i) => { out += line(`M${COL_X[ci] + NODE_W} ${y(i)}H${bus}`, active(nd.state)); });
      next.nodes.forEach((nd, i) => { out += line(`M${bus} ${y(i)}H${COL_X[ci + 1]}`, active(nd.state)); });
    }
  });
  v.columns.forEach((col, ci) => col.nodes.forEach((nd, i) => {
    const x = COL_X[ci], top = y(i) - NODE_H / 2;
    out += `<g class="ops-node s-${nd.state}" style="--i:${n++}"><title>${esc(`${nd.label}: ${nd.detail}`)}</title><rect x="${x}" y="${top}" width="${NODE_W}" height="${NODE_H}" rx="8"/>`
      + `<circle class="ops-dot" cx="${x + 16}" cy="${top + 18}" r="5"/>`
      + `<text class="ops-name" x="${x + 30}" y="${top + 22}">${esc(cut(nd.label, 24))}</text>`
      + `<text class="ops-sub" x="${x + 16}" y="${top + 41}">${esc(cut(t(c.lang, `ops.state.${nd.state}`), 34))}</text></g>`;
  }));
  return `<div class="ops-map"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t(c.lang, 'ops.diagram'))}" class="ops-svg">${out}</svg></div>`;
}

// The same facts as plain text, for screen readers and small screens, so the picture is never the only way to read them.
const textList = (c: Ctx, v: OpsView) => v.columns.map((col) => `<h3>${esc(t(c.lang, `ops.col.${col.key}`))}</h3><ul class="list">`
  + (col.nodes.length ? col.nodes.map((nd) => `<li><strong>${esc(nd.label)}</strong> <span class="tag">${esc(t(c.lang, `ops.state.${nd.state}`))}</span><br><span class="muted">${esc(nd.detail)}</span></li>`).join('')
    : `<li class="muted">${esc(t(c.lang, 'ops.none'))}</li>`) + '</ul>').join('');

export const operationsPage = (c: Ctx, v: OpsView) => page(c, t(c.lang, 'tab.operations'),
  `<h1>${esc(t(c.lang, 'tab.operations'))}</h1><p class="muted">${esc(t(c.lang, 'ops.intro'))}</p>${diagram(c, v)}`
  + `<p class="muted">${esc(t(c.lang, 'ops.legend'))}</p><h2>${esc(t(c.lang, 'ops.list'))}</h2>${textList(c, v)}`, 'operations');
