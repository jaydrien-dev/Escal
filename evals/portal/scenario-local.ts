import { llmDecide, runAgent } from './agent.ts';
import { READ_POST, Session, findBrowser } from './browser.ts';
import { PASSWORD, SCENARIOS, USER, startScenarioSite, type Result } from './scenarios.ts';

// One scenario on THIS PC (no sandbox), printing what the agent sees at every step. For debugging only; the real trial runs in E2B (scenario-trial.ts).
//   node --env-file=.env --experimental-transform-types evals/portal/scenario-local.ts <id>
const sc = SCENARIOS.find((s) => s.id === process.argv[2]);
if (!sc) throw new Error(`No scenario "${process.argv[2]}". Ids: ${SCENARIOS.map((s) => s.id).join(', ')}`);
const site = await startScenarioSite();
const s = await Session.open(site.url, { username: USER, password: sc.wrongPassword ? `${PASSWORD}-wrong` : PASSWORD }, findBrowser(), false, { loginPaths: ['/login', '/auth'], extraOrigins: sc.sso ? [site.ssoUrl] : [], readPost: READ_POST });
try {
  await s.page.goto(`${site.url}${sc.start ?? `/login?next=${encodeURIComponent(`/s/${sc.id}/`)}`}`);
  let n = 0;
  const out = await runAgent(s, sc.goal, async (sys, user) => { console.log(`--- step ${++n} page ---\n${user.split('<page>')[1]?.slice(0, 1400)}`); const r = await llmDecide(sys, user); console.log(`>>> ${r}`); return r; }, 18, { handOver: async (q) => (sc.person ? sc.person(q) : null) });
  const r: Result = { out, log: site.ctx.log, hits: site.ctx.hits, blocked: s.blocked, dialogs: s.dialogs, downloads: s.downloads.map((d) => ({ name: d.name, content: d.content, head: d.bytes.subarray(0, 8).toString('latin1') })) };
  console.log(`\nstatus ${out.status}\nanswer ${out.answer}\nproblems: ${JSON.stringify(sc.score(r))}`);
} finally { await s.close(); await site.close(); }
