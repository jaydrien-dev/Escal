// Styles of the My business canvas (web/canvas.ts). No imports, so web/style.ts can use it without a loop.
export const canvasCss = `
.bz-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--space-2) var(--space-4);margin:0 0 var(--space-4)}
.bz-head h1{margin:0}
.ribbon{display:flex;gap:0;list-style:none;margin:0;padding:0}
.ribbon li{padding:var(--space-1) var(--space-4);border:0.0625rem solid var(--border-control);background:var(--surface-0);color:var(--muted);font-size:var(--label-size)}
.ribbon li:first-child{border-radius:var(--radius-md) 0 0 var(--radius-md)}.ribbon li:last-child{border-radius:0 var(--radius-md) var(--radius-md) 0}
.ribbon li.past{color:var(--ink)}.ribbon li.now{background:var(--brand);border-color:var(--brand);color:var(--surface-0);font-weight:700}
.bz-lede{margin:0 0 var(--space-4);font-size:var(--body-lg-size);color:var(--ink)}
.bz-wrap{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--space-4);align-items:start}
@media (min-width:64rem){.bz-wrap{grid-template-columns:minmax(0,1fr) 28rem}.bz-chat{position:sticky;top:var(--space-4);height:calc(100vh - 2rem);display:flex;flex-direction:column}.bz-chat .bz-msgs{flex:1;min-height:0;max-height:none}}
.bz-canvas{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:var(--space-2)}
.bz-canvas>.wide{grid-column:1/-1}
.flowcard{padding:var(--space-2);border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0);overflow-x:auto}
svg.flow{display:block;width:100%;min-width:28rem;height:auto}
svg.flow .fn rect{fill:var(--surface-100);stroke:var(--border-control);stroke-width:1.5;stroke-dasharray:5 4}
svg.flow .fn.on rect{fill:var(--surface-0);stroke:var(--brand);stroke-dasharray:none;stroke-width:2}
svg.flow .fl{fill:var(--muted);font:700 13px var(--font-sans);text-transform:uppercase;letter-spacing:.04em}
svg.flow .fn.on .fl{fill:var(--brand)}
svg.flow .ft{fill:var(--ink);font:16px var(--font-sans)}svg.flow .ft.dim{fill:var(--muted);font-style:italic}
svg.flow .fa{fill:none;stroke:var(--muted);stroke-width:1.5}svg.flow .fh{fill:var(--muted)}
details.tile{border:0.0625rem solid var(--border-subtle);border-left:0.25rem solid var(--border-control);border-radius:var(--radius-md);background:var(--surface-0);padding:0}
details.tile.on{border-left-color:var(--brand)}details.tile.direction.on{border-left-color:var(--success)}
details.tile>summary{display:block;list-style:none;cursor:pointer;padding:var(--space-2) var(--space-4);min-height:2.75rem}
details.tile>summary::-webkit-details-marker{display:none}
details.tile h2{display:block;margin:0;font-size:var(--label-size);line-height:var(--label-line);color:var(--muted);text-transform:uppercase;letter-spacing:.04em;font-weight:700}
details.tile .snip{display:block;margin:var(--space-1) 0 0;color:var(--ink);overflow-wrap:anywhere}
details.tile .snip.dim{color:var(--muted);font-style:italic}
details.tile[open]{grid-column:1/-1}
details.tile .more{padding:0 var(--space-4) var(--space-4)}
.tile .tag{margin-left:var(--space-1)}
.bz-chat{border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0);padding:var(--space-4)}
.bz-chat h2{margin:0 0 var(--space-2);font-size:var(--heading-2-size)}
.bz-msgs{max-height:60vh;overflow-y:auto;display:flex;flex-direction:column;gap:var(--space-2);margin:0 0 var(--space-2)}
.bz-msg{padding:var(--space-2) var(--space-4);border-radius:var(--radius-md);background:var(--surface-100);overflow-wrap:anywhere;white-space:pre-wrap}
.bz-msg.you{background:var(--brand);color:var(--surface-0);align-self:flex-end}
.bz-send{display:flex;gap:var(--space-2)}.bz-send textarea{flex:1;min-height:3rem;resize:vertical}
.bz-start{display:flex;flex-wrap:wrap;gap:var(--space-2);margin:var(--space-4) 0}
.bz-new{margin:var(--space-6) 0 0}.bz-new summary{cursor:pointer;color:var(--muted)}
.bz-new form{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center;margin-top:var(--space-2)}
`;

export const clientsCss = `
.cl-shell{display:grid;grid-template-columns:minmax(12rem,16rem) minmax(0,1fr);gap:var(--space-4);align-items:start}
@media (max-width:47.99rem){.cl-shell{grid-template-columns:minmax(0,1fr)}}
.cl-side{border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0);padding:var(--space-2)}
.cl-side .side-list{list-style:none;margin:var(--space-2) 0 0;padding:0}
.cl-main{min-width:0;padding-bottom:7rem}
.cl-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--space-2) var(--space-4);margin:0 0 var(--space-4)}.cl-head h1{margin:0}
.cl-agents{display:flex;flex-wrap:wrap;gap:var(--space-3);margin:0 0 var(--space-2)}
.cl-agent{display:grid;place-items:center;width:3.25rem;height:3.25rem;padding:0;font:inherit;color:var(--ink);cursor:pointer;border:0.125rem solid var(--border-subtle);border-radius:50%;background:var(--surface-0)}
.cl-agent .avatar{width:2.5rem;height:2.5rem}.cl-agent .avatar svg{width:1.4rem;height:1.4rem}
.cl-name,.cl-does,.cl-cap{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.cl-agent[data-state=working]{border-color:var(--brand);animation:clpulse 1.6s ease-in-out infinite}
.cl-agent[aria-pressed=true]{border-color:var(--ink);box-shadow:0 0 0 0.1875rem var(--border-control)}
@keyframes clpulse{0%,100%{box-shadow:0 0 0 0 var(--border-control)}50%{box-shadow:0 0 0 0.5rem var(--surface-100)}}
@media (prefers-reduced-motion:reduce){.cl-agent[data-state=working]{animation:none}}
.cl-logbox{margin-top:var(--space-2)}.cl-logbox h2{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.cl-log{list-style:none;margin:0;padding:var(--space-2);display:flex;flex-direction:column;gap:var(--space-2);height:calc(100vh - 15rem);min-height:20rem;overflow-y:auto;border:0.0625rem solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--surface-0)}
.cl-log .msg{max-width:min(46rem,100%);align-self:flex-start;padding:var(--space-2) var(--space-4);border-radius:var(--radius-md);background:var(--surface-100);overflow-wrap:anywhere}
.cl-log .msg.you{align-self:flex-end;background:var(--brand);color:var(--surface-0)}
.cl-log .who{font-size:var(--label-size);opacity:.8}.cl-log .msg p{margin:var(--space-1) 0 0}
.cl-log .biz-diagram{max-width:100%;height:auto;margin-top:var(--space-2);background:var(--surface-0);border-radius:var(--radius-md)}
.cl-log .ev{font-size:var(--label-size);padding:0 var(--space-2)}.cl-log time{margin-right:var(--space-1);font-variant-numeric:tabular-nums}
.cl-bar{position:fixed;left:0;right:0;bottom:0;z-index:15;padding:var(--space-2) var(--space-4);background:var(--surface-0);border-top:0.0625rem solid var(--border-control);box-shadow:var(--shadow-raised)}
.app.has-nav .cl-bar{left:12rem}
@media (max-width:47.99rem){.app.has-nav .cl-bar{left:0;bottom:4rem}}
.cl-bar[hidden]{display:none}
.cl-to{margin:0 0 var(--space-1);color:var(--muted)}.cl-row{display:flex;gap:var(--space-2);align-items:flex-end}.cl-row textarea{flex:1;min-height:3rem;max-height:8rem;resize:vertical}
.cl-note{margin:var(--space-1) 0 0;min-height:1.25rem}
`;

export const landingCss = `
.tabs .locked{display:block;padding:var(--space-2) var(--space-4);color:var(--muted);cursor:not-allowed;opacity:.6}
.lp{border:0.0625rem solid var(--border-control);border-radius:var(--radius-lg);overflow:hidden;background:var(--surface-0)}
.lp-bar{display:flex;align-items:center;gap:var(--space-1);padding:var(--space-1) var(--space-2);background:var(--surface-100);border-bottom:0.0625rem solid var(--border-subtle)}
.lp-bar i{width:.625rem;height:.625rem;border-radius:50%;background:var(--border-control)}.lp-bar em{margin-left:var(--space-2);flex:1;padding:0 var(--space-2);border-radius:var(--radius-md);background:var(--surface-0);color:var(--muted);font-style:normal;font-size:var(--label-size)}
.lp-page{padding:var(--space-2) var(--space-4) var(--space-4)}
.lp-nav{display:flex;gap:var(--space-4);align-items:center;padding:var(--space-1) 0 var(--space-2);color:var(--muted);font-size:var(--label-size)}.lp-nav strong{margin-right:auto;color:var(--ink);font-size:var(--body-lg-size)}
.lp-hero{padding:var(--space-8) var(--space-4);text-align:center;background:var(--surface-100);border-radius:var(--radius-md)}
.lp-hero h3{margin:0 0 var(--space-2);font-size:var(--heading-1-size);line-height:var(--heading-1-line);color:var(--ink)}.lp-hero p{margin:0 auto var(--space-4);max-width:34rem;color:var(--body);font-size:var(--body-lg-size)}
.lp-hero.empty h3,.lp-col.empty h4,.lp-col.empty p{color:var(--muted)}.lp-hero.empty h3{font-style:italic}
.lp-btn{display:inline-block;padding:var(--space-2) var(--space-4);border-radius:var(--radius-md);background:var(--brand);color:var(--surface-0);font-weight:700}.lp-btn.small{padding:var(--space-1) var(--space-2);font-size:var(--label-size)}
.lp-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:var(--space-4);margin-top:var(--space-4)}.lp-cols.one{grid-template-columns:minmax(0,1fr)}
.lp-col h4{margin:0 0 var(--space-1);font-size:var(--label-size);text-transform:uppercase;letter-spacing:.04em;color:var(--brand)}.lp-col p{margin:0}.lp-col.empty p{font-style:italic}
.lp-note{margin:var(--space-1) 0 0}
.bz-work{display:block;overflow-wrap:anywhere;margin:0 0 var(--space-1);padding:var(--space-1) var(--space-2);border-radius:var(--radius-md);background:var(--surface-100);color:var(--ink)}
.bz-work i{display:inline-block;margin-right:var(--space-1);width:.625rem;height:.625rem;border-radius:50%;background:var(--brand);animation:clpulse 1.6s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.bz-work i{animation:none}}
.area-top{padding-bottom:var(--space-4);padding-bottom:0}.area-top .cl-log{height:auto;min-height:0;max-height:13rem}
.area-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(22rem,1fr));gap:var(--space-4);align-items:start;margin-top:var(--space-4)}.area-grid>.card{margin:0}
.area-top+.card,.area-top~.card{margin-top:var(--space-4)}
main>.card{max-width:60rem}
.bz-send{flex-wrap:wrap}.bz-send textarea{flex:1 0 100%}.bz-send .iconbtn{min-width:2.75rem}.bz-file{flex:1 0 100%;margin:0}.bz-attach input{position:absolute;opacity:0;width:0;height:0}
`;
