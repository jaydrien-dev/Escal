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
.tabs a{min-width:0;overflow-wrap:anywhere;padding:var(--space-1)}
main:has(.ops-split){max-width:none}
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
.a-sales{--dot:var(--agent-green)}.a-admin{--dot:var(--agent-indigo)}
.a-secretary{--dot:var(--agent-pink)}.a-marketing{--dot:var(--agent-orange)}.a-strategy{--dot:var(--agent-yellow)}.a-research{--dot:var(--agent-brown)}.a-builder{--dot:var(--agent-red)}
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
`;

export const css = cssVariables() + base + ops + chat;
