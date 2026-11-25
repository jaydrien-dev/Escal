import { canvasCss, clientsCss, landingCss } from './canvas-css.ts';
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
main{padding:var(--space-4) clamp(var(--space-4),3vw,var(--space-8));padding-bottom:calc(var(--space-8) + 4.5rem);max-width:none;overflow-wrap:anywhere}
/* A page of plain text keeps a readable line; grids, canvases and cards use the whole width (founder, 24 Nov 2026: the right side of every page was empty). */
main>p,main>ul,main>ol,main>form,main>h1,main>h2,main>.banner,main>.summary{max-width:60rem}
.tabs{position:fixed;left:0;right:0;bottom:0;display:flex;background:var(--surface-0);border-top:0.0625rem solid var(--border-subtle);z-index:5}
.tabs a{flex:1;min-height:3.5rem;display:flex;align-items:center;justify-content:center;text-align:center;padding:var(--space-1) var(--space-2);color:var(--body);text-decoration:none;font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight);border-top:0.25rem solid transparent}
.tabs a[aria-current=page]{color:var(--brand);border-top-color:var(--brand);font-weight:700}
.badge{display:inline-block;margin:0 0 var(--space-4);padding:0 var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-sm);background:var(--surface-0);color:var(--ink);font-size:var(--label-size);line-height:var(--label-line);font-weight:var(--label-weight)}
.muted{color:var(--muted)}
.status{margin:0 0 var(--space-2);color:var(--muted);font-size:var(--label-size)}
.status.hot{color:var(--token-warning-TODO);font-weight:700}
.glance{display:flex;flex-wrap:wrap;gap:var(--space-2);margin:0 0 var(--space-4)}
.glance a,.glance span{flex:1 1 7rem;display:block;padding:var(--space-2) var(--space-4);background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);color:var(--muted);text-decoration:none;font-size:var(--label-size);line-height:var(--label-line)}
.glance b{display:block;color:var(--ink);font-size:var(--heading-1-size);line-height:1.1;font-weight:700}
.glance a:hover{box-shadow:var(--shadow-card)}
.glance .hot b{color:var(--token-warning-TODO)}
.lane h2{margin:var(--space-4) 0 var(--space-2);color:var(--muted);font-size:var(--label-size);line-height:var(--label-line);font-weight:700}
.lane .card{margin-bottom:var(--space-2)}
.lane.lead>.card:first-of-type{box-shadow:var(--shadow-raised);border-color:var(--border-control)}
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
.rtable{overflow-x:auto;margin:var(--space-2) 0}.rtable table{border-collapse:collapse;min-width:100%}.rtable th,.rtable td{border:0.0625rem solid var(--border-subtle);padding:var(--space-1) var(--space-2);text-align:left;vertical-align:top}.rtable th{background:var(--surface-100);color:var(--ink)}
.rlist{margin:var(--space-2) 0;padding-left:var(--space-6)}
.rflow{margin:var(--space-2) 0}.rflow-row{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1);margin:0 0 var(--space-2)}.rnode{padding:var(--space-1) var(--space-2);background:var(--surface-100);border:0.0625rem solid var(--border-control);border-radius:var(--radius-md);color:var(--ink)}.rarrow{color:var(--brand);font-weight:700}
.rchoice{margin:var(--space-2) 0}.rq{margin:0 0 var(--space-1);font-weight:600}.rpick{display:block;min-height:2.75rem;padding:var(--space-1) 0}
pre.msg-text{overflow-x:auto;background:var(--surface-100);padding:var(--space-2);border-radius:var(--radius-md)}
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

// Operations canvas. Colour comes from the Ledger variables. Motion is decoration only, and stops for people who ask for less.
const ops = `
.tabs a{min-width:0;overflow-wrap:normal;hyphens:none;padding:var(--space-1) 0;font-size:min(var(--label-size),3.2vw)}
main:has(.ops-split),main:has(.hgrid){max-width:none}
.ops-split{display:grid;gap:var(--space-4)}
.ops-canvas{order:1;min-width:0}
.ops-chat{order:2;min-width:0}
@media (min-width:64rem){.ops-split{grid-template-columns:minmax(18rem,24rem) minmax(0,1fr);align-items:start}.ops-chat{order:1}.ops-canvas{order:2}}
.ops-chat{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-4)}
.ops-chat h2,.ops-canvas>h2{margin-top:0}
.ops-chat ol.msgs{max-height:26rem;overflow:auto}
.ops-canvas{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-4)}
.lane{margin:0 0 var(--space-4)}
.lane-head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1) var(--space-2)}
.lane-head h2,.lane-head h3{margin:0}
.dot{display:inline-block;width:0.625rem;height:0.625rem;border-radius:50%;margin-right:var(--space-1);background:var(--border-control)}
.dot.live{background:var(--success);animation:ops-pulse 1.8s ease-in-out infinite}
.dot.practice{background:var(--brand);animation:ops-pulse 1.8s ease-in-out infinite}
.dot.proposed,.dot.building{background:none;border:0.125rem dashed var(--brand)}
.dot.building{animation:ops-pulse 1.4s ease-in-out infinite}
ol.flow{list-style:none;margin:var(--space-2) 0 0;padding:0;max-width:34rem}
ol.flow>li{position:relative;display:block;margin:0 0 var(--space-4);padding:var(--space-2) var(--space-4) var(--space-2) 3.5rem;background:var(--surface-100);border:0.0625rem solid var(--border-subtle);border-left:0.25rem solid var(--border-control);border-radius:var(--radius-lg);animation:ops-rise 0.5s ease both;animation-delay:calc(var(--i) * 70ms)}
ol.flow>li.approval{border-left-color:var(--brand)}
ol.flow>li:not(:last-child)::after{content:'';position:absolute;left:1.5rem;top:100%;width:0.125rem;height:var(--space-4);background:repeating-linear-gradient(to bottom,var(--brand) 0 0.375rem,transparent 0.375rem 0.75rem);background-size:100% 0.75rem;animation:ops-down 0.9s linear infinite}
.lane.proposed ol.flow>li,.lane.building ol.flow>li{border-style:dashed}
.lane.proposed ol.flow>li:not(:last-child)::after,.lane.building ol.flow>li:not(:last-child)::after{opacity:0.5}
.step-n{position:absolute;left:0.5rem;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:1.75rem;height:1.75rem;border-radius:50%;background:var(--brand);color:var(--surface-0);font-size:var(--label-size);font-weight:700}
.step-kind{display:block;color:var(--muted);font-size:var(--label-size);line-height:var(--label-line)}
.step-label{display:block;color:var(--ink);font-weight:600}
.step-by{display:block;font-size:var(--label-size)}
.subs{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:var(--space-4)}
.lane.sub{margin:0;padding:var(--space-4);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg)}
.lane.sub ol.flow>li{padding-top:var(--space-1);padding-bottom:var(--space-1)}
@keyframes ops-down{to{background-position:0 0.75rem}}
@keyframes ops-pulse{50%{opacity:0.3}}
@keyframes ops-rise{from{opacity:0;transform:translateY(0.5rem)}}
@media (prefers-reduced-motion:reduce){ol.flow>li,ol.flow>li::after,.dot{animation:none}}
`;

// Chat landing, session list and agent dots (colours approved by the founder, 5 Nov 2026: red, orange, yellow, green, blue, indigo, pink, brown).
const chat = `
.chat-home{max-width:40rem;margin:0 auto;padding-top:var(--space-8)}
.chat-home textarea{width:100%}
a.btn{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 var(--space-4);border-radius:var(--radius-md);border:0.0625rem solid var(--border-control);background:var(--surface-0);color:var(--ink);text-decoration:none;font-size:var(--label-size);font-weight:var(--label-weight)}
.scroll{max-height:70vh;overflow-y:auto}
.stage{display:inline-block;padding:0 var(--space-2);border-radius:var(--radius-md);border:0.0625rem solid var(--border-control);font-size:var(--label-size);color:var(--ink);margin-left:var(--space-2)}
.client-bar{padding:var(--space-2) var(--space-4);border-bottom:0.0625rem solid var(--border-control)}
.adots{display:inline-flex;gap:var(--space-1);vertical-align:middle;margin-left:var(--space-2)}
.adot{display:inline-block;width:0.75rem;height:0.75rem;border-radius:50%;background:var(--dot);border:0.0625rem solid var(--surface-0);box-shadow:0 0 0 0.0625rem var(--border-control)}
.a-sales{--dot:var(--agent-green)}
.a-accounting{--dot:var(--agent-blue)}.a-admin{--dot:var(--agent-indigo)}
.a-secretary{--dot:var(--agent-pink)}.a-marketing{--dot:var(--agent-orange)}.a-strategy{--dot:var(--agent-yellow)}.a-research{--dot:var(--agent-brown)}
.top{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2);margin:0 0 var(--space-4)}
.sr{position:absolute;width:0.0625rem;height:0.0625rem;margin:-0.0625rem;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
details.fold{margin:var(--space-4) 0;border-top:0.0625rem solid var(--border-subtle)}
details.fold>summary{min-height:3rem;color:var(--ink);font-size:var(--body-lg-size);font-weight:500}
/* One session: chats on the left, the conversation in the middle, the box at the bottom. On a phone the list is the Chats link. */
main:has(.chat-shell){max-width:none;padding:0}
main:has(.chat-shell) .top{margin:0;padding:var(--space-1) var(--space-4)}
main:has(.chat-shell) footer{display:none}
.chat-shell{display:grid;grid-template-columns:minmax(0,1fr);height:calc(100dvh - 7rem)}
.chat-side{display:none}
.chat-main{display:grid;grid-template-rows:auto auto minmax(0,1fr) auto auto;min-width:0;min-height:0}
.chat-main>.chat-head{grid-row:1}.chat-main>.ctx{grid-row:2;display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;padding:var(--space-1) var(--space-4);border-bottom:0.0625rem solid var(--border-subtle)}.chat-main>.chat-scroll{grid-row:3}.chat-main>.formzone{grid-row:4}.chat-main>.composer{grid-row:5}
.chat-head{display:flex;align-items:center;gap:var(--space-2);padding:0 var(--space-4);border-bottom:0.0625rem solid var(--border-subtle)}
.chat-head h1{margin:0;font-size:var(--body-lg-size);line-height:var(--body-lg-line);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chat-head .btn{margin-left:auto;min-height:2.25rem;white-space:nowrap}
.chat-back{display:inline-flex;align-items:center;min-height:2.75rem}
.chat-scroll{overflow-y:auto;display:flex;flex-direction:column-reverse;padding:0 var(--space-4)}
.chat-inner{width:100%;max-width:48rem;margin:0 auto;padding:var(--space-4) 0}
ol.bubbles{list-style:none;margin:0;padding:0}
.b{display:flex;gap:var(--space-2);margin:0 0 var(--space-4);align-items:flex-start}
.b.user{flex-direction:column;align-items:flex-end}
.bubble{max-width:100%;min-width:0;overflow-wrap:anywhere;border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0);padding:var(--space-2) var(--space-4)}
.b.user .bubble{max-width:85%;background:var(--surface-0);border-color:var(--border-control)}
.b.agent .bubble{flex:1 1 auto;box-shadow:var(--shadow-card)}
.b.state{align-items:center;gap:8px;padding:2px 0}
.b.state .avatar{width:20px;height:20px;flex:none}
.b.state .st-line{color:var(--muted);font-size:.9em}
.b.state .st-stuck{color:var(--danger)}
.b.typing .bubble{font-style:italic;opacity:.75}.b.typing .bubble::after{content:'.';animation:typing 1.2s steps(1,end) infinite}@keyframes typing{0%{content:'.'}33%{content:'..'}66%{content:'...'}}form.composer.sending .send{opacity:.6}@media (prefers-reduced-motion:reduce){.b.typing .bubble::after{animation:none;content:'...'}}
.sent{margin:var(--space-1) 0 0;color:var(--muted);font-size:var(--label-size)}
.avatar{flex:none;display:inline-flex;align-items:center;justify-content:center;width:2rem;height:2rem;border-radius:50%;background:var(--dot);color:var(--glyph,var(--surface-0));box-shadow:0 0 0 0.0625rem var(--border-control)}
.avatar svg{width:1.125rem;height:1.125rem}
.avatar.a-helper{--dot:var(--surface-0);--glyph:var(--ink)}
.a-strategy,.a-marketing{--glyph:var(--ink)}
.composer{padding:var(--space-2) var(--space-4) var(--space-4);background:var(--surface-100)}
.composer>textarea{display:block;width:100%;max-width:48rem;margin:0 auto;min-height:3.5rem;max-height:10rem;resize:vertical;border-radius:var(--radius-lg)}
.composer-bar{display:flex;align-items:center;gap:var(--space-2);max-width:48rem;margin:var(--space-2) auto 0}
.composer-bar .send{margin-left:auto;display:inline-flex;align-items:center;gap:var(--space-1)}
.iconbtn{display:inline-flex;align-items:center;justify-content:center;position:relative;width:2.75rem;height:2.75rem;padding:0;border-radius:var(--radius-md);border:0.0625rem solid var(--border-control);background:var(--surface-0);color:var(--ink);cursor:pointer}
.iconbtn:has(:focus-visible){outline:0.1875rem solid var(--brand);outline-offset:0.125rem}
.filename{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:var(--label-size)}
.iconbtn[aria-pressed=true]{background:var(--danger);border-color:var(--danger);color:var(--surface-0)}
.voice-status{max-width:48rem;margin:var(--space-1) auto 0;min-height:1.25rem}
.iconbtn:disabled{cursor:not-allowed;color:var(--muted);border-color:var(--border-subtle)}
.side-list{list-style:none;margin:var(--space-2) 0 0;padding:0}
.side-list a{display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);min-height:2.75rem;padding:0 var(--space-2);border-radius:var(--radius-md);color:var(--body);text-decoration:none}
.side-list a[aria-current=page]{background:var(--surface-0);color:var(--ink);font-weight:700;box-shadow:0 0 0 0.0625rem var(--border-subtle)}
.side-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media print{.tabs,.top,footer,.noprint,.banner{display:none!important}main{max-width:none;padding:0}body{background:var(--surface-0)}}
.doc{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-6)}.doc-head{display:flex;justify-content:space-between;gap:var(--space-4);flex-wrap:wrap;margin-bottom:var(--space-4)}.doc-head h1{margin:0}.doc-ref{text-align:right}.doc table{width:100%;border-collapse:collapse;margin:var(--space-4) 0}.doc th,.doc td{border-bottom:0.0625rem solid var(--border-subtle);padding:var(--space-1) var(--space-2);text-align:left}.doc td:nth-child(n+2),.doc tfoot td{text-align:right}
ul.tree{list-style:none;margin:0;padding:0 0 0 var(--space-4)}ul.tree.root{padding-left:0}ul.tree li{margin:var(--space-1) 0}ul.tree ul.tree{border-left:0.125rem solid var(--border-control);margin-left:var(--space-2)}
ul.tree summary{cursor:pointer;min-height:2.25rem;display:flex;align-items:center;gap:var(--space-1);font-weight:600;color:var(--ink)}
li.filed{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:baseline;padding:var(--space-1) var(--space-2);background:var(--surface-100);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-md)}.code{font-variant-numeric:tabular-nums;color:var(--brand)}
@media (min-width:48rem){
  .chat-shell{grid-template-columns:16rem minmax(0,1fr);height:calc(100dvh - 3.25rem)}
  .chat-side{display:block;overflow-y:auto;padding:var(--space-2);border-right:0.0625rem solid var(--border-subtle)}
  .chat-back{display:none}
  .chat-head{min-height:3rem}
}
.top .badge{margin:0}
.count{display:inline-block;min-width:1.5rem;margin-left:var(--space-1);padding:0 var(--space-1);border-radius:var(--radius-md);background:var(--brand);color:var(--surface-0);font-size:var(--label-size);font-weight:700;text-align:center}
a.btn.primary{background:var(--brand);border-color:var(--brand);color:var(--surface-0)}
.card .actions button{flex:1 1 8rem;min-height:3rem}
.card.clear .summary{font-size:var(--body-lg-size)}

/* The form card (13 Nov 2026): sits over the bottom of the chat, scrolls inside, keeps "remember" (left) and "Done" (right) in sight. */
.formzone{padding:0 var(--space-2);min-height:0}
.formcard{display:flex;flex-direction:column;max-height:min(22rem,48vh);margin:var(--space-2) 0;background:var(--surface-0);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);box-shadow:var(--shadow-raised)}
.formcard-head{display:flex;justify-content:space-between;align-items:center;gap:var(--space-2);padding:var(--space-2) var(--space-4);border-bottom:0.0625rem solid var(--border-subtle)}
.formcard-body{flex:1 1 auto;overflow-y:auto;padding:var(--space-2) var(--space-4)}
.formcard-foot{display:flex;justify-content:space-between;align-items:center;gap:var(--space-2);padding:var(--space-2) var(--space-4);border-top:0.0625rem solid var(--border-subtle)}
.formcard .f{display:block;margin:var(--space-2) 0 var(--space-1);font-weight:500}
.formcard input[type=text],.formcard input[type=password],.formcard input[type=date],.formcard input[type=number],.formcard select{width:100%;min-height:2.75rem;box-sizing:border-box}
.formcard fieldset{border:0;padding:0;margin:var(--space-2) 0}.formcard legend{padding:0;font-weight:500}
.chips{display:flex;flex-wrap:wrap;gap:var(--space-1)}.chips label{position:relative}.chips input{position:absolute;opacity:0;inset:0;margin:0}
.chips span{display:inline-block;min-height:2.5rem;line-height:2.5rem;padding:0 var(--space-4);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}
.chips input:checked+span{background:var(--brand);color:var(--surface-0);border-color:var(--brand)}.chips input:focus-visible+span{outline:0.1875rem solid var(--brand);outline-offset:0.125rem}
.formcard .remember{display:flex;align-items:center;gap:var(--space-1);font-size:var(--label-size);min-width:0}.formcard-foot .primary{flex:none;white-space:nowrap}.formcard .quiet{background:none;border:0;color:var(--muted);text-decoration:underline;cursor:pointer}

.previewlines{margin:var(--space-2) 0;padding-left:var(--space-4)}.previewlines li{margin:0 0 var(--space-1)}
.tablewrap{overflow-x:auto;margin:var(--space-2) 0}.compare{border-collapse:collapse;width:100%}.compare th,.compare td{border:0.0625rem solid var(--border-subtle);padding:var(--space-1) var(--space-2);text-align:left;vertical-align:top}.compare thead th{background:var(--surface-100)}
.rangepick{display:flex;flex-wrap:wrap;gap:var(--space-1);align-items:center}.rangepick label{flex:1 0 100%}

.jobstrip{background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-left:0.25rem solid var(--brand);border-radius:var(--radius-lg);padding:var(--space-2) var(--space-4);margin:var(--space-2) 0}
.jobstrip header{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1) var(--space-2)}.jobstrip header .inline{margin-left:auto}.jobstrip p{margin:var(--space-1) 0}
.jobsteps{list-style:none;margin:var(--space-1) 0;padding:0}.jobsteps li{padding:0 0 0 1.5rem;position:relative;color:var(--muted)}.jobsteps li::before{content:'✓';position:absolute;left:0;color:var(--brand)}
.jobsteps li.now{color:var(--ink);font-weight:500}.jobsteps li.now::before{content:'…'}
.filecard{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-1) var(--space-2);padding:var(--space-1) 0;border-top:0.0625rem solid var(--border-subtle)}.ftype{border:0.0625rem solid var(--border-control);border-radius:var(--radius-sm);padding:0 var(--space-1);font-size:var(--label-size);color:var(--muted)}

.snoozechips{margin:var(--space-2) 0 0;display:flex;flex-wrap:wrap;gap:var(--space-1);align-items:center}.chipbtn{min-height:2rem;padding:0 var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0);color:var(--body);cursor:pointer}
.awaystrip{margin:var(--space-2) 0;background:var(--surface-0);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);padding:var(--space-1) var(--space-4)}.awaystrip summary{cursor:pointer;font-weight:500}

.dropzone{position:relative;display:flex;flex-direction:column;gap:var(--space-1);align-items:center;justify-content:center;min-height:5rem;padding:var(--space-4);border:0.125rem dashed var(--border-control);border-radius:var(--radius-lg);background:var(--surface-100);text-align:center}
.dropzone input[type=file]{max-width:100%}

.viewwrap{margin:var(--space-2) 0;border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);overflow:hidden;background:var(--surface-0)}.viewwrap img{display:block;width:100%;height:auto;cursor:crosshair}
.viewbar{display:flex;flex-wrap:wrap;gap:var(--space-1);align-items:center;margin:var(--space-2) 0}.viewbar input{min-height:2.75rem}
.viewwrap.zoom{overflow:auto;max-height:70vh}.viewwrap.zoom img{width:auto;max-width:none}.formcard-head .quiet{white-space:nowrap}
/* Helper screens: a small tile on the Helpers page, a large panel with tabs beside or above the chat (off until a person picks a layout) */
.layouts{display:flex;align-items:center;gap:var(--space-1);margin-left:auto}.layouts button{min-height:2.25rem;padding:0 var(--space-2)}.layouts button[aria-pressed=true]{background:var(--brand);border-color:var(--brand);color:var(--surface-0)}
.screen-panel{display:block;min-width:0;min-height:0;overflow:auto;padding:var(--space-2) var(--space-4);background:var(--surface-100);border-bottom:0.0625rem solid var(--border-subtle)}
.chat-shell[data-layout=side],.chat-shell[data-layout=top],.chat-shell[data-layout=theater]{grid-template-rows:minmax(0,40%) minmax(0,1fr)}
.screen-pic[hidden],.screen-term[hidden],.screen-cursor[hidden],.screen-tabs[hidden]{display:none}
.layouts button,.layouts>span{white-space:nowrap}.chat-head{flex-wrap:wrap}
.screen-tabs{display:flex;flex-wrap:wrap;gap:var(--space-1);margin-bottom:var(--space-2)}
.screen-home{display:flex;flex-direction:column;min-height:100%}
.home-flow{flex:1 1 auto;min-height:14rem;display:flex;flex-direction:column;gap:var(--space-2);padding-bottom:var(--space-3)}
.home-bottom{margin-top:auto;border-top:0.0625rem solid var(--border-subtle);padding-top:var(--space-2)}
.home-flow h2{margin:0;font-size:var(--body-lg-size)}
.flow-track{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--space-1)}
.flow-stage{padding:var(--space-1) var(--space-2);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);color:var(--muted);background:var(--surface-0)}
.flow-stage.past{color:var(--text);border-color:var(--brand)}.flow-stage.on{background:var(--brand);color:var(--surface-0);border-color:var(--brand)}.flow-stage.lost{background:var(--danger);border-color:var(--danger)}
.flow-actors{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(9rem,1fr));gap:var(--space-2)}
.flow-actor{display:grid;grid-template-columns:auto 1fr;column-gap:var(--space-2);align-items:center;opacity:.55}
.flow-actor .flow-cap{grid-column:2;font-size:.85em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.flow-actor[data-state=thinking],.flow-actor[data-state=talking],.flow-actor[data-state=doing],.flow-actor[data-state=stuck],.flow-actor[data-state=done]{opacity:1}
.flow-actor[data-state=thinking] .avatar,.flow-actor[data-state=talking] .avatar,.flow-actor[data-state=doing] .avatar{animation:flowblink 1s ease-in-out infinite}
.flow-actor[data-state=stuck] .flow-cap{color:var(--danger)}
@keyframes flowblink{50%{opacity:.3}}.tabs a.pulse{animation:flowblink 1.2s ease-in-out infinite}.tabs a.pulse:focus,.tabs a.pulse:hover{animation:none}@media (prefers-reduced-motion:reduce){.flow-actor .avatar,.helpcard .avatar,.tabs a.pulse{animation:none!important}}
.flow-events{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;font-size:.9em}
.flow-event{color:var(--muted);padding-left:var(--space-2);border-left:0.125rem solid var(--border-subtle)}.flow-event.ev-stage{border-left-color:var(--brand);color:var(--text)}
.flow-empty[hidden]{display:none}
.screen-home[hidden],.screen[hidden]{display:none}.screen-home h2{margin:0 0 var(--space-1);font-size:var(--body-lg-size)}
.helpcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(13rem,1fr));gap:var(--space-2);margin:var(--space-2) 0}
.helpcard{padding:var(--space-2) var(--space-4);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0)}
.helpcard header{display:flex;align-items:center;gap:var(--space-2)}.helpcard header strong{flex:1;min-width:0}.helpcard p{margin:var(--space-1) 0}
.helpcard .card-state{min-height:1.25em;margin:0 0 var(--space-1);font-weight:600}.helpcard[data-state=thinking] .avatar,.helpcard[data-state=talking] .avatar,.helpcard[data-state=doing] .avatar{animation:flowblink 1s ease-in-out infinite}.helpcard[data-state=stuck] .card-state{color:var(--danger)}.pullform .muted{display:block;margin-top:var(--space-2)}.bigbox{width:100%}@media (max-width:30rem){.layouts>.muted{display:none}}.del{margin-left:var(--space-2);color:var(--muted)}.del svg{width:1.125rem;height:1.125rem;vertical-align:middle}.deleter{position:relative;display:inline-block;margin-left:var(--space-2);border:0;padding:0}.deleter summary{display:inline-flex;vertical-align:middle;color:var(--muted);cursor:pointer;list-style:none}.deleter summary::-webkit-details-marker{display:none}.deleter summary svg{width:1.125rem;height:1.125rem}.deleter form{position:absolute;right:0;top:100%;z-index:20;width:16rem;padding:var(--space-2);background:var(--surface-0);border:0.0625rem solid var(--border-control);border-radius:var(--radius-md)}.briefbar{display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;padding:var(--space-2) var(--space-4) var(--space-4);background:var(--surface-100)}.briefbar p{margin:0}.room{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;background:var(--surface-100);overflow:auto}.room[hidden]{display:none}.room [hidden]{display:none!important}.room-head{display:flex;align-items:center;gap:var(--space-4);flex-wrap:wrap;padding:var(--space-2) var(--space-4);border-bottom:0.0625rem solid var(--border-subtle)}.room-head h2{margin:0}.room-goal{flex:1;margin:0;min-width:10rem}.room-body{flex:1;display:grid;grid-template-columns:minmax(0,3fr) minmax(16rem,1fr);gap:var(--space-4);padding:var(--space-4)}@media (max-width:48rem){.room-body{grid-template-columns:1fr}}.room-agents{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:var(--space-4);align-content:center}.room-agent{display:flex;flex-direction:column;align-items:center;gap:var(--space-2);width:100%;padding:var(--space-4);border-radius:var(--radius-lg);border:0.125rem solid var(--border-subtle);background:var(--surface-0);cursor:default;text-align:center}.room-agent .avatar{width:4.5rem;height:4.5rem;border-radius:50%;display:inline-flex;align-items:center;justify-content:center}.room-agent .avatar svg{width:2rem;height:2rem}.room-agent[data-state=working]{opacity:.7}.room-agent[data-state=working] .avatar{animation:flowblink 2s ease-in-out infinite}.room-agent[data-state=asking]{cursor:pointer;border-color:var(--brand);animation:roompulse 1.1s ease-in-out infinite}.room-agent[data-state=clear]{border-color:var(--success);box-shadow:0 0 1.25rem var(--success)}.room-agent[data-state=clear] .room-cap{color:var(--success);font-weight:700}.room-agent[data-state=failed] .room-cap{color:var(--danger)}@keyframes roompulse{50%{box-shadow:0 0 1.5rem var(--brand)}}@media (prefers-reduced-motion:reduce){.room-agent,.room-agent .avatar{animation:none!important}}.room-side{display:flex;flex-direction:column;gap:var(--space-4);align-self:end}.room-mic{display:inline-flex;align-items:center;gap:var(--space-1)}.room-mic svg{width:1.25rem;height:1.25rem}.room-side form{display:flex;flex-direction:column;gap:var(--space-2)}.room-inputs{display:flex;gap:var(--space-2);flex-wrap:wrap}.room-mic span{margin-left:var(--space-1)}.room-q{font-weight:600}.room-kind{display:block}.room-allclear{color:var(--success);font-weight:700;margin:0}.workdot{display:none;width:0.5rem;height:0.5rem;border-radius:50%;background:var(--brand)}.helpcard.on .workdot{display:inline-block}
.cmds{display:flex;flex-wrap:wrap;gap:var(--space-1)}.cmd{min-height:0;padding:0.125rem var(--space-2);border:0.0625rem solid var(--border-control);border-radius:999px;background:var(--surface-100);color:var(--ink);font-size:var(--label-size);cursor:pointer;text-align:left}.cmd:hover{border-color:var(--brand)}
.facts{display:flex;flex-wrap:wrap;gap:var(--space-2);margin-top:var(--space-2)}.fact{display:flex;flex-direction:column;padding:var(--space-2) var(--space-4);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0);font-size:var(--label-size)}.screen-tab{min-height:2.25rem}.screen-tab.on{border-color:var(--brand);font-weight:700}.screen-tab.ended{color:var(--muted)}
.screen-frame{position:relative;border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);overflow:hidden;background:var(--surface-0)}
.screen-pic{display:block;width:100%;height:auto}.screen-full .screen-pic{cursor:pointer}.screen-full.driving .screen-pic{cursor:crosshair}.screen-full.driving .screen-frame{box-shadow:0 0 0 0.1875rem var(--brand)}
.screen-full .screen-pic{width:auto;max-width:100%;max-height:calc(100dvh - 14rem);margin:0 auto}.chat-shell[data-layout=top] .screen-full .screen-pic{max-height:calc(52dvh - 9rem)}
.screen-term{margin:0;padding:var(--space-2);min-height:10rem;max-height:20rem;overflow:auto;background:var(--surface-100);color:var(--ink);font:var(--label-size)/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.screen-cursor{position:absolute;pointer-events:none;z-index:2;transition:left .35s ease,top .35s ease}.screen-cursor.a-person{--dot:var(--ink)}.screen-cursor.a-helper{--dot:var(--brand)}
.screen-arrow{display:block;width:0.875rem;height:1.125rem;background:var(--dot);clip-path:polygon(0 0,100% 62%,56% 68%,78% 100%,58% 100%,38% 72%,0 100%)}
.screen-who{position:absolute;left:0.75rem;top:1rem;white-space:nowrap;padding:0 var(--space-1);border-radius:var(--radius-md);background:var(--dot);color:var(--glyph,var(--surface-0));font-size:var(--label-size);font-weight:600}
.screen-cap,.screen-state{margin:var(--space-1) 0;font-size:var(--label-size)}.screen-small .screen-cap{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.screen-small .screen-state{display:none}
.screen-ask,.screen-pad{margin:var(--space-2) 0;padding:var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}.screen-ask[hidden],.screen-pad[hidden]{display:none}
.screen-pad{display:flex;flex-wrap:wrap;gap:var(--space-1);align-items:center}.screen-pad>p{flex:1 0 100%;margin:0}
.hgrid{list-style:none;margin:var(--space-2) 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(8rem,1fr));gap:var(--space-2)}.hcard{min-width:0;padding:var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}.hhead{margin:0 0 var(--space-1)}.hthought{margin:0;font-size:var(--label-size);overflow-wrap:break-word}.hfeed li{overflow-wrap:break-word}
.screen-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(11rem,1fr));gap:var(--space-2);margin:var(--space-2) 0}
.screen-tile{min-width:0}.screen-link{display:block;font-size:var(--label-size);font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.screen-small .screen-pic{max-height:7rem;object-fit:cover;object-position:top}
@media (prefers-reduced-motion:reduce){.screen-cursor{transition:none}}
/* On a phone the panel is only as tall as it needs to be: Home is folded to its tab bar until its tab is tapped, and a running screen takes at most a third of the height */
@media (max-width:47.99rem){
  .chat-shell[data-layout=side],.chat-shell[data-layout=top],.chat-shell[data-layout=theater]{grid-template-rows:auto minmax(0,1fr)}
  .screen-panel{max-height:36dvh;padding:var(--space-1) var(--space-4)}.screen-panel .screen-tabs{margin-bottom:var(--space-1)}
  .screen-stage:not(.open) .screen-home{display:none}
}
@media (min-width:48rem){
  .chat-shell[data-layout=side]{grid-template-columns:16rem minmax(0,3fr) minmax(0,2fr);grid-template-rows:minmax(0,1fr)}
  .chat-shell[data-layout=side] .screen-panel{border-bottom:0;border-right:0.0625rem solid var(--border-subtle)}
  .chat-shell[data-layout=top]{grid-template-columns:16rem minmax(0,1fr);grid-template-rows:minmax(0,1.3fr) minmax(0,1fr)}
  .chat-shell[data-layout=top] .chat-side{grid-row:1 / span 2}
  .chat-shell[data-layout=theater]{grid-template-columns:minmax(0,3fr) minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
  .chat-shell[data-layout=theater] .chat-side{display:none}
  .chat-shell[data-layout=theater] .screen-panel{border-bottom:0;border-right:0.0625rem solid var(--border-subtle)}
}

/* Calm extras: a thumbnail, two small tool icons, four small view words, an empty place with one button */
.thumb{flex:none;position:relative;display:inline-block;width:2.5rem;height:3.25rem;overflow:hidden;border:0.0625rem solid var(--border-control);border-radius:var(--radius-md);background:var(--surface-0)}
.thumb i{position:absolute;left:0.2rem;top:0.2rem;width:8rem;font-style:normal;font-size:0.625rem;line-height:1.35;color:var(--muted);white-space:pre-wrap;transform:scale(.26);transform-origin:0 0}
.planrow{display:flex;gap:var(--space-2);align-items:flex-start}.consq{margin:var(--space-1) 0;font-size:var(--label-size)}
.top{position:relative}.tools{margin-left:auto;display:flex;gap:var(--space-1);align-items:center}
.tool{display:inline-flex;align-items:center;justify-content:center;width:2.25rem;height:2.25rem;padding:0;border:0.0625rem solid var(--border-control);border-radius:50%;background:var(--surface-0);color:var(--ink);cursor:pointer;text-decoration:none}
details.tool>summary{list-style:none;display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;cursor:pointer}details.tool>summary::-webkit-details-marker{display:none}
details.searchtool{position:relative}
details.searchtool>form{position:absolute;right:0;top:2.75rem;z-index:6;display:flex;gap:var(--space-1);width:min(22rem,88vw);padding:var(--space-2);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0);box-shadow:var(--shadow-card)}
details.searchtool>form input{flex:1;min-width:0}
.seg{display:flex;flex-wrap:wrap;gap:var(--space-1);margin:var(--space-1) 0 var(--space-4)}
.seg a{padding:0.125rem var(--space-2);border:0.0625rem solid transparent;border-radius:999px;color:var(--muted);font-size:var(--label-size);text-decoration:none}
.seg a[aria-current=page]{border-color:var(--border-control);background:var(--surface-0);color:var(--ink);font-weight:600}
.empty{padding:var(--space-4) 0}.empty p{margin:0 0 var(--space-2)}
details.suggest .iconbtn{width:1.75rem;height:1.75rem;min-width:0;min-height:0;padding:0}details.suggest form{display:inline-flex;vertical-align:middle}.screen-live{position:absolute;left:var(--space-2);top:var(--space-2);z-index:3;display:inline-flex;align-items:center;gap:0.375rem;padding:0.0625rem var(--space-2);border-radius:999px;background:var(--surface-0);border:0.0625rem solid var(--border-control);font-size:var(--label-size);font-weight:700;color:var(--ink)}.screen-live[hidden]{display:none}.screen-live i{width:0.5rem;height:0.5rem;border-radius:50%;background:var(--brand);animation:livepulse 1.4s ease-in-out infinite}@keyframes livepulse{0%,100%{opacity:1}50%{opacity:.25}}@media (prefers-reduced-motion:reduce){.screen-live i{animation:none}}
.screen-ripple{position:fixed;width:1.5rem;height:1.5rem;margin:-0.75rem 0 0 -0.75rem;border-radius:50%;border:0.125rem solid var(--brand);pointer-events:none;z-index:50;animation:screen-ripple .45s ease-out forwards}@keyframes screen-ripple{from{transform:scale(.3);opacity:.9}to{transform:scale(1.6);opacity:0}}
.screen-canvas{display:block;width:auto;max-width:100%;max-height:calc(100dvh - 14rem);margin:0 auto;outline:none;cursor:pointer;background:var(--surface-0)}.screen-canvas[hidden]{display:none}.screen-canvas:focus-visible{outline:0.125rem solid var(--brand);outline-offset:-0.125rem}.screen-full.driving .screen-canvas{cursor:default}.chat-shell[data-layout=top] .screen-canvas{max-height:calc(52dvh - 9rem)}
.screen-full.live .screen-pad form,.screen-full.live .screen-pad [data-key],.screen-full.live .screen-pad [data-dy]{display:none}
.screen-stop{margin:var(--space-1) 0}.screen-stop[hidden]{display:none}
.searchbox{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;margin:var(--space-4) 0}.searchbox input[type=search]{flex:1 1 18rem;min-height:3rem;font-size:1.125rem}.searchbox .plain{display:flex;align-items:center;gap:var(--space-1)}
.mchips{display:flex;flex-wrap:wrap;gap:var(--space-1);align-items:center;margin:var(--space-2) 0}.mchip{display:inline-block;min-height:2.5rem;line-height:2.5rem;padding:0 var(--space-4);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0);text-decoration:none}.mchip.on{background:var(--brand);color:var(--surface-0);border-color:var(--brand)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:var(--space-4);list-style:none;padding:0}.stat{display:block;padding:var(--space-4);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0);text-decoration:none}.stat strong{display:block;font-size:2rem}
.table-wrap{overflow-x:auto}.grid{border-collapse:collapse;width:100%}.grid th,.grid td{padding:var(--space-2) var(--space-4);text-align:left;border-bottom:0.0625rem solid var(--border-control)}
.art-list{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr));gap:var(--space-4)}.art{display:flex;flex-direction:column;gap:var(--space-2);padding:var(--space-4);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}.art h2{font-size:1.125rem;margin:0}.art-thumb{display:flex;align-items:center;justify-content:center;height:9rem;background:var(--surface-100);border-radius:var(--radius-lg);overflow:hidden;text-decoration:none}.art-thumb img{max-width:100%;max-height:100%;object-fit:contain}.art-doc{font-weight:600;color:var(--muted)}.art-big img{max-width:100%;height:auto;border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0)}.art-frame{width:100%;height:32rem;border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0)}.art-src{white-space:pre-wrap;overflow:auto}
.connectors{margin:var(--space-4) 0}.conn{list-style:none;padding:0;margin:0;border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}.conn-row{display:grid;grid-template-columns:9.5rem 1fr;gap:var(--space-1) var(--space-4);padding:var(--space-2) var(--space-4);border-bottom:0.0625rem solid var(--border-subtle)}.conn-row:last-child{border-bottom:0}.conn-state{font-weight:600;white-space:nowrap}.s-attention .conn-state{color:var(--token-warning-TODO)}.s-off .conn-state,.s-not_set_up .conn-state{color:var(--token-status-neutral-TODO)}.conn-detail{grid-column:2}@media (max-width:30rem){.conn-row{grid-template-columns:1fr}.conn-detail{grid-column:1}}
.views{display:flex;gap:var(--space-4);border-bottom:0.0625rem solid var(--border-control);margin:var(--space-2) 0}.views a{padding:var(--space-2) 0;text-decoration:none;border-bottom:0.1875rem solid transparent}.views a[aria-current=page]{border-bottom-color:var(--brand);font-weight:600}
.filed details{flex:1 1 100%;margin-top:var(--space-2)}.card h2{margin-top:0}.card{padding:var(--space-4);margin:var(--space-4) 0;border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0)}.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:var(--space-2)}.facts dd{margin:0}

/* Top bar: search bar, notifications bell (popup, then a list down the right edge), account */
.tools{flex:0 1 auto;min-width:0;max-width:100%;flex-wrap:wrap;justify-content:flex-end}.topsearch{display:flex;align-items:center;gap:var(--space-1);flex:1 1 6rem;max-width:18rem;min-width:0;height:2.25rem;padding:0 var(--space-2);border:0.0625rem solid var(--border-control);border-radius:999px;background:var(--surface-0);color:var(--muted)}
.topsearch input{flex:1;width:auto;min-width:0;margin:0;border:0;background:transparent;padding:0;min-height:0;height:100%;outline:none}
.topsearch:focus-within{border-color:var(--brand)}
details.notif{position:relative}details.notif>summary{position:relative}
details.notif .count{position:absolute;top:-0.25rem;right:-0.25rem;min-width:1.125rem;margin:0;padding:0 0.25rem;font-size:0.6875rem;line-height:1.125rem;text-align:center}
details.notif>input.nview{display:none}
.npop{position:absolute;right:0;top:2.75rem;z-index:6;width:min(24rem,92vw);max-height:70vh;overflow:auto;padding:var(--space-2) var(--space-4);border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);background:var(--surface-0);box-shadow:var(--shadow-card)}
.npop h2,.ndrawer h2{margin:var(--space-1) 0}
.nlist{list-style:none;margin:0;padding:0}.nlist li{border-top:0.0625rem solid var(--border-subtle)}.nlist li:first-child{border-top:0}


.nfrom{display:block;font-size:var(--label-size);color:var(--muted)}.ntext{display:block}
.nall{margin:var(--space-2) 0;cursor:pointer}.nempty{margin:var(--space-2) 0}
.ndrawer{display:none;position:fixed;top:0;right:0;bottom:0;z-index:20;width:min(24rem,100vw);overflow:auto;padding:var(--space-2) var(--space-4);background:var(--surface-0);border-left:0.0625rem solid var(--border-control);box-shadow:var(--shadow-card)}
.nview:checked ~ .npop{display:none}.nview:checked ~ .ndrawer{display:block}
@media (max-width:40rem){.npop{position:fixed;left:var(--space-2);right:var(--space-2);top:6rem;width:auto}}
.nhead{display:flex;align-items:center;justify-content:space-between;gap:var(--space-2)}.nhead .btn{cursor:pointer}

.nrow summary{color:var(--ink);list-style:none;cursor:pointer;display:block;padding:var(--space-2) 0}.nrow summary::-webkit-details-marker{display:none}
.nrow.unread .ntext{font-weight:700}.udot{display:inline-block;width:0.5rem;height:0.5rem;margin-right:0.375rem;border-radius:50%;background:var(--brand)}
.nrow summary.urgent .nfrom::after{content:" !";font-weight:700}
.nact{margin:0 0 var(--space-2);gap:var(--space-1)}.nact form.inline{margin:0}.nact .snoozechips,.nact .sayline{flex-basis:100%}
.nhead .nmark{min-height:0;padding:var(--space-1) var(--space-2)}

/* Sign-up and organisation pages; colour groups in the notification list */
.center-card{max-width:30rem;margin:var(--space-8) auto;text-align:center}.center-card form,.center-card .card{text-align:left}.center-card .card{margin:var(--space-4) 0}
.google{width:100%;min-height:2.75rem;margin:var(--space-2) 0;border:0.0625rem solid var(--border-control);border-radius:var(--radius-md);background:var(--surface-0);color:var(--muted);cursor:not-allowed}.or{margin:var(--space-2) 0}
.joincode{font-size:1.75rem;letter-spacing:0.2em;font-family:ui-monospace,monospace;color:var(--ink)}
.nrow{border-left:0.25rem solid var(--ncat,var(--border-subtle));padding-left:var(--space-2);margin:var(--space-1) 0}
.nrow.cat-decide{--ncat:var(--brand)}.nrow.cat-urgent{--ncat:var(--danger)}.nrow.cat-todo{--ncat:var(--success)}.nrow.cat-question{--ncat:var(--border-control)}.nrow.cat-info{--ncat:var(--border-subtle)}
.ncat{font-weight:700;color:var(--ncat,var(--muted))}.nrow.cat-question .ncat,.nrow.cat-info .ncat{color:var(--muted)}

.choices{display:flex;flex-wrap:wrap;gap:var(--space-2);justify-content:center;margin:var(--space-4) 0}.choices .btn{text-decoration:none}
.invite{margin:var(--space-4) 0}.invite input{max-width:36rem}
.members{list-style:none;margin:var(--space-2) 0;padding:0}.member{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2) var(--space-4);padding:var(--space-2) 0;border-top:0.0625rem solid var(--border-subtle)}.member .who{flex:1 1 12rem}.member .act{min-width:9rem}.member.off{opacity:.7}
.leavebar{margin:var(--space-8) 0 var(--space-4);padding-top:var(--space-4);border-top:0.0625rem solid var(--border-subtle)}
a.btn.leave,button.leave{background:var(--danger);border-color:var(--danger);color:var(--surface-0);text-decoration:none}

.settings-search{display:flex;gap:var(--space-2);margin:var(--space-2) 0 var(--space-4);max-width:32rem}.settings-search input{flex:1;margin:0}
.settings-toc{display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-2);margin:0 0 var(--space-4)}.settings-toc a{padding:0.125rem var(--space-2);border:0.0625rem solid var(--border-control);border-radius:999px;background:var(--surface-0);color:var(--ink);text-decoration:none;font-size:var(--label-size)}
.sgroup{margin:0 0 var(--space-6)}.sgroup>h2{margin-bottom:var(--space-2)}
.orgtabs{margin-top:0}.mact{display:inline-flex;gap:var(--space-1);flex-wrap:wrap}

.sgroup{margin:0 0 var(--space-6)}.sgroup>h2{margin:var(--space-8) 0 var(--space-1);padding-bottom:var(--space-1);border-bottom:0.125rem solid var(--ink)}
.sgroup details.fold{margin:0;border-top:0;border-bottom:0.0625rem solid var(--border-subtle)}
.sgroup details.fold>summary{display:flex;align-items:center;min-height:2.75rem;padding:0;cursor:pointer;list-style:none;font-size:var(--body-size);font-weight:600}
.sgroup details.fold>summary::-webkit-details-marker{display:none}
.sgroup details.fold>summary::before{content:"\\25B8";flex:none;width:1.5rem;color:var(--muted)}
.sgroup details.fold[open]>summary::before{content:"\\25BE"}
.sgroup details.fold>*:not(summary){margin-left:1.5rem;max-width:44rem}
.sgroup details.fold[open]{padding-bottom:var(--space-2)}
.sgroup>div[id^=s-]{max-width:44rem}

`;

export const css = cssVariables() + base + ops + chat + canvasCss + clientsCss + landingCss;
