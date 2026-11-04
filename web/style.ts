import { cssVariables } from './tokens.ts';

// Colours come from the Ledger variables only. Sizes are in rem so text can scale to 200%.
const base = `
*{box-sizing:border-box}
html{font-size:100%}
body{margin:0;background:var(--surface-100);color:var(--body);font-family:var(--font-sans);font-size:var(--body-size);line-height:var(--body-line);font-weight:var(--body-weight)}
h1{margin:0 0 var(--space-2);color:var(--ink);font-size:var(--heading-1-size);line-height:var(--heading-1-line);font-weight:var(--heading-1-weight);letter-spacing:-0.02em;overflow-wrap:anywhere}
h2{margin:0;color:var(--ink);font-size:var(--heading-2-size);line-height:var(--heading-2-line);font-weight:var(--heading-2-weight)}
p{margin:0 0 var(--space-2)}
a{color:var(--brand)}
:focus-visible{outline:0.1875rem solid var(--brand);outline-offset:0.125rem}
.skip{position:absolute;left:var(--space-2);top:-6rem;background:var(--surface-0);padding:var(--space-2);z-index:10}
.skip:focus{top:var(--space-2)}
.app{min-height:100vh}
main{padding:var(--space-4);padding-bottom:calc(var(--space-8) + 4.5rem);max-width:60rem;overflow-wrap:anywhere}
.tabs{position:fixed;left:0;right:0;bottom:0;display:flex;background:var(--surface-0);border-top:0.0625rem solid var(--border-subtle);z-index:5}
.tabs a{flex:1;min-height:3.5rem;display:flex;align-items:center;justify-content:center;text-align:center;padding:var(--space-1) var(--space-2);color:var(--body);text-decoration:none;font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight);border-top:0.25rem solid transparent}
.tabs a[aria-current=page]{color:var(--brand);border-top-color:var(--brand);font-weight:700}
.badge{display:inline-block;margin:0 0 var(--space-4);padding:0 var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-sm);background:var(--surface-0);color:var(--ink);font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight)}
.muted{color:var(--muted)}
.card{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);box-shadow:var(--shadow-card);padding:var(--space-4);margin:0 0 var(--space-4)}
.card header{display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-2);color:var(--muted);font-size:var(--label-size);line-height:var(--label-line);margin-bottom:var(--space-2)}
.card .summary{color:var(--ink);font-weight:500;margin:0 0 var(--space-2)}
.chip{color:var(--token-status-neutral-TODO)}
.warn{color:var(--token-warning-TODO);font-weight:700}
.pair{display:flex;flex-wrap:wrap;gap:var(--space-4);margin:var(--space-2) 0}
.pair section{flex:1 1 12rem;min-width:0}
.pair h3{margin:0;color:var(--muted);font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight)}
dl{margin:0}
dt{color:var(--muted);font-size:var(--label-size)}
dd{margin:0 0 var(--space-1);color:var(--ink)}
.actions{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:flex-end;margin-top:var(--space-4)}
.actions label{flex:1 1 12rem}
label{display:block;font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight);color:var(--ink)}
input,textarea,select{display:block;width:100%;min-height:2.75rem;margin-top:var(--space-1);padding:var(--space-1) var(--space-2);background:var(--surface-0);color:var(--ink);border:0.0625rem solid var(--border-control);border-radius:var(--radius-md);font:inherit}
button,.button{min-height:2.75rem;padding:0 var(--space-4);border-radius:var(--radius-md);border:0.0625rem solid var(--border-control);background:var(--surface-0);color:var(--ink);font:inherit;font-size:var(--label-size);font-weight:var(--label-weight);cursor:pointer}
button.primary{background:var(--brand);border-color:var(--brand);color:var(--surface-0)}
button.danger{color:var(--danger);border-color:var(--danger)}
details{margin-top:var(--space-2)}
summary{min-height:2.75rem;display:flex;align-items:center;color:var(--brand);cursor:pointer;font-size:var(--label-size);font-weight:var(--label-weight)}
.banner{background:var(--surface-0);border:0.0625rem solid var(--border-control);border-left:0.375rem solid var(--success);border-radius:var(--radius-md);padding:var(--space-2) var(--space-4);margin:0 0 var(--space-4);color:var(--ink)}
.banner.error{border-left-color:var(--danger)}
footer{margin-top:var(--space-8);color:var(--muted);font-size:var(--label-size)}
footer form{display:inline}
footer a,footer button{display:inline-flex;align-items:center;min-height:2.75rem;margin-right:var(--space-2)}
footer button{border:0;background:none;color:var(--brand);text-decoration:underline;padding:0}
pre{white-space:pre-wrap;background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-md);padding:var(--space-4);color:var(--ink)}
ol.trail{list-style:none;margin:0;padding:0}
ol.trail li{background:var(--surface-0);border-left:0.25rem solid var(--border-control);padding:var(--space-2) var(--space-4);margin:0 0 var(--space-2)}
textarea{min-height:5.5rem}
input[type=checkbox]{display:inline-block;width:1.5rem;min-height:1.5rem;margin:0 var(--space-1) 0 0;vertical-align:middle}
h2{margin:var(--space-8) 0 var(--space-2)}
h3{margin:var(--space-4) 0 var(--space-1);color:var(--ink);font-size:var(--body-size);font-weight:700}
ul.list,ol.msgs,ol.steps{list-style:none;margin:0 0 var(--space-4);padding:0}
ul.list li,ol.steps li{background:var(--surface-0);border-left:0.25rem solid var(--border-control);padding:var(--space-2) var(--space-4);margin:0 0 var(--space-1)}
ol.msgs li{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-2) var(--space-4);margin:0 0 var(--space-2)}
ol.msgs li.user{border-left:0.375rem solid var(--border-control)}
ol.msgs li.agent{border-left:0.375rem solid var(--brand)}
.msg-meta{color:var(--muted);font-size:var(--label-size);margin:0}
.msg-text{white-space:pre-wrap;margin:0}
.tag{display:inline-block;padding:0 var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-sm);color:var(--ink);font-size:var(--label-size);font-weight:var(--label-weight)}
.tag.on{border-color:var(--success);color:var(--success)}
.tag.paused{border-color:var(--danger);color:var(--danger)}
.stack>*{margin-bottom:var(--space-2)}
form.inline{display:inline}
.pair-items{display:flex;flex-wrap:wrap;gap:var(--space-4)}
.pair-items>div{flex:1 1 14rem;min-width:0}
@media (min-width:48rem){
  .tabs{top:0;right:auto;width:12rem;flex-direction:column;border-top:0;border-right:0.0625rem solid var(--border-subtle);padding-top:var(--space-4)}
  .tabs a{flex:none;justify-content:flex-start;border-top:0;border-left:0.25rem solid transparent;padding-left:var(--space-4)}
  .tabs a[aria-current=page]{border-left-color:var(--brand)}
  .app.has-nav main{margin-left:12rem;padding-bottom:var(--space-8)}
}
`;

// Operations picture. Colour comes from the Ledger variables. Motion is decoration only, and stops for people who ask for less.
const ops = `
.tabs a{min-width:0;overflow-wrap:anywhere;padding:var(--space-1)}
.ops-map{overflow-x:auto;background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-2);margin:0 0 var(--space-4)}
.ops-svg{display:block;width:100%;min-width:56rem;height:auto}
.ops-col{fill:var(--muted);font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase}
.ops-edge{fill:none;stroke:var(--border-control);stroke-width:1.5;opacity:0.45}
.ops-edge.flow{stroke:var(--brand);opacity:1;stroke-dasharray:6 8;animation:ops-flow 1.1s linear infinite}
.ops-node rect{fill:var(--surface-100);stroke:var(--border-subtle);stroke-width:1.5;transition:stroke 0.2s}
.ops-node{animation:ops-rise 0.5s ease both;animation-delay:calc(var(--i) * 35ms)}
.ops-node:hover rect{stroke:var(--brand)}
.ops-name{fill:var(--ink);font-size:14px;font-weight:700}
.ops-sub{fill:var(--muted);font-size:12px}
.ops-dot{fill:var(--border-control)}
.s-working .ops-dot{fill:var(--success);animation:ops-pulse 1.8s ease-in-out infinite}
.s-waiting .ops-dot{fill:var(--brand);animation:ops-pulse 1.1s ease-in-out infinite}
.s-problem .ops-dot{fill:var(--danger)}
.s-problem rect{stroke:var(--danger)}
.s-off .ops-dot{fill:none;stroke:var(--muted);stroke-width:1.5}
.s-off .ops-name,.s-off .ops-sub{opacity:0.7}
@keyframes ops-flow{to{stroke-dashoffset:-14}}
@keyframes ops-pulse{50%{opacity:0.3}}
@keyframes ops-rise{from{opacity:0;transform:translateY(0.5rem)}}
@media (prefers-reduced-motion:reduce){.ops-node,.ops-edge.flow,.ops-dot{animation:none}}
`;

export const css = cssVariables() + base + ops;
