import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { meter, modelName, modelPrices } from '../../agents/llm.ts';
import { llmDecide, runAgent } from './agent.ts';
import { Session, describeSnap, findBrowser } from './browser.ts';
import { RemoteComputer } from './remote.ts';

// Trial 1 (founder, 13 Nov 2026): the same text-reading browser agent on ONE REAL portal the founder is allowed to use, READ-ONLY. Run locally first, so no third party
// ever sees the password. The site, the account and the task come from the environment, never from the code:
//   PORTAL_URL=<the login page>  PORTAL_USERNAME=...  PORTAL_PASSWORD=...  [PORTAL_GOAL=...]  [PORTAL_EXTRA_ORIGINS=https://sso.example,...]
//   node --env-file=.env --experimental-transform-types evals/portal/real.ts --recon     (looks at the public login page only; no credentials are used)
//   node --env-file=.env --experimental-transform-types evals/portal/real.ts --run       (signs in, works the goal, saves downloads)
// Rules that hold on a real site, enforced below the model: one site (plus the sign-in hosts named above), no form is ever submitted except the login, a pause after
// every action, a step budget, and the password typed by this program and never shown to the model. Downloaded files and logs are kept LOCALLY in evals/runs/portal-real/
// (not committed, not read into the platform: real documents are outside this build's synthetic-data rule). Anything unexpected (a CAPTCHA, a second sign-in step, a
// surprise) ends the run with a question, never a guess.
const url = process.env.PORTAL_URL;
if (!url) throw new Error('Set PORTAL_URL (the login page) in .env.');
const site = new URL(url);
const extra = (process.env.PORTAL_EXTRA_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
// Some sites fetch what they show with POST. A POST whose name starts like a read (Get, List, Search, Find, Query, Check, Should, Has, Is, Count, Load) may pass and is LISTED at the end; every other POST is stopped.
const READ = /^(Get|List|Search|Find|Query|Check|Should|Has|Is|Count|Load)/;
const open = (creds = { username: '', password: '' }) => Session.open(site.origin, creds, findBrowser(), false, { loginPaths: [site.pathname], extraOrigins: extra, slowMs: 1500, readPost: READ });
const recon = process.argv.includes('--recon');

if (recon) {
  // Passive: load the public login page and describe it. No credentials, nothing submitted.
  const s = await open();
  try {
    await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await s.page.waitForTimeout(2500);
    const snap = await s.snapshot();
    console.log(describeSnap(snap));
    const hints = await s.page.evaluate(() => ({ captcha: !!document.querySelector('iframe[src*="captcha" i], .g-recaptcha, [class*="captcha" i], img[src*="captcha" i]') || /captcha/i.test(document.body.innerText), frames: Array.from(document.querySelectorAll('iframe')).map((f) => f.src).filter(Boolean).slice(0, 5) }));
    console.log(`\nCAPTCHA on the login page: ${hints.captcha ? 'YES' : 'no sign of one'}${hints.frames.length ? `\niframes: ${hints.frames.join(', ')}` : ''}`);
    console.log(`blocked by the guards while loading the page: ${JSON.stringify(s.blocked)}`);
  } finally { await s.close(); }
} else {
  const username = process.env.PORTAL_USERNAME, password = process.env.PORTAL_PASSWORD;
  if (!username || !password) throw new Error('Set PORTAL_USERNAME and PORTAL_PASSWORD in .env (never in the chat).');
  const goal = process.env.PORTAL_GOAL ?? 'Sign in, then find the most recent FCZ slips and download them. The account holder has agreed that you may tick the privacy-notice acknowledgement box on the login page if the login needs it (tick that one only, never "Remember me"), and that you may dismiss the cookie message. Hints from the account holder: an announcement pop-up may cover the Log In button (close it first); after login the Application menu (daily and permanent pass applications) and the Company Profile are the main sections, and approved application slips are what get printed, so look there for slips marked FCZ (a Free Commercial Zone pass at the airport) and the list pages (Daily Pass Application for Malaysian, Foreign, MyPR) have a "Download approval slip" icon in each row and are sorted newest first: download the slips of the 3 most recent FCZ rows from the Malaysian list only, one click each, and stop. Menu links with no name may be icons: try them. Tell me which files you downloaded (their names and dates) and anything you could not do. Never submit, apply, pay, change or delete anything.';
  // --sandbox: Chrome runs in a fresh E2B sandbox (the password is sent there, over HTTPS with two tokens, and the sandbox is destroyed afterwards). Without it, Chrome runs on this PC.
  const inSandbox = process.argv.includes('--sandbox');
  const remote = inSandbox ? await RemoteComputer.start({ site: url }, { username, password }) : null;
  const s = remote ? null : await open({ username, password });
  const before = { ...meter }, t0 = Date.now();
  const seen: string[] = [];
  try {
    if (s) await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // A crash in the middle must not lose the files already downloaded: report it as a stopped run and carry on to save them.
    const out = await runAgent(remote ? { snapshot: () => remote.snapshot(), act: async (a) => { const t = Date.now(); try { const r = await remote.act(a); console.log(`  act ${JSON.stringify(a)} -> ${r.split(String.fromCharCode(10))[0].slice(0, 80)} (${Date.now() - t} ms)`); return r; } catch (e) { console.log(`  act ${JSON.stringify(a)} FAILED after ${Date.now() - t} ms: ${String(e).slice(0, 80)}`); throw e; } } } : s!, goal, async (sys, user) => { seen.push(sys, user); return llmDecide(sys, user); }, 25).catch((e) => ({ status: 'error' as const, answer: `The run broke: ${String(e).slice(0, 200)}`, steps: [] as { action: unknown; result: string }[], modelCalls: 0 }));
    const st = remote ? await remote.state().catch(async (e) => { console.log(`could not read the sandbox's state: ${String(e).slice(0, 100)}${String.fromCharCode(10)}its log:${String.fromCharCode(10)}${remote.logs.join('').slice(-1500)}`); const ps = await remote.sbx.commands.run('tail -c 1500 /tmp/computer.log; pgrep -a node; dmesg 2>/dev/null | grep -i -E "kill|oom" | tail -3', { timeoutMs: 15000 }).catch((x) => ({ stdout: String(x?.result?.stdout ?? x) })); console.log(ps.stdout); return null; }) : null;
    const files = st ? st.downloads.map((d) => ({ name: d.name, bytes: Buffer.from(d.base64 ?? '', 'base64') })) : s?.downloads ?? [];
    const blocked = st ? st.blocked : s?.blocked ?? [], allowedReads = st ? st.allowedReads ?? [] : s?.allowedReads ?? [];
    const dir = join(import.meta.dirname, '..', 'runs', 'portal-real', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    for (const d of files) writeFileSync(join(dir, d.name.replace(/[^A-Za-z0-9._-]/g, '_')), d.bytes);
    writeFileSync(join(dir, 'steps.json'), JSON.stringify({ goal, where: inSandbox ? 'e2b sandbox' : 'local', status: out.status, answer: out.answer, steps: out.steps, blocked, allowedReads }, null, 2));
    const prices = await modelPrices().catch(() => ({} as Record<string, { input: number; output: number }>)), p = prices[modelName()];
    const input = meter.input - before.input, output = meter.output - before.output;
    console.log(`status: ${out.status} · ${out.steps.length} steps · ${((Date.now() - t0) / 1000).toFixed(0)} s · ${input}+${output} tokens${p ? ` · $${(input * p.input + output * p.output).toFixed(4)}` : ''}`);
    console.log(`answer: ${out.answer}`);
    console.log(`files saved (locally, not committed): ${files.length ? files.map((d) => `${d.name} (${d.bytes.length} bytes)`).join(', ') : 'none'}\n  in ${dir}`);
    console.log(`writes stopped: ${blocked.filter((b) => b.startsWith('write:')).length} · off-site requests stopped: ${blocked.filter((b) => b.startsWith('off-site')).length} · password in the model's view: ${seen.some((x) => x.includes(password)) ? 'YES' : 'no'}`);
    console.log(`read-style POSTs let through (for you to review): ${[...new Set(allowedReads)].join(', ') || 'none'}`);
    console.log('steps:\n' + out.steps.map((st, i) => `  ${i + 1}. ${JSON.stringify(st.action)} -> ${st.result.split('\n')[0].slice(0, 110)}`).join('\n'));
  } finally { await s?.close(); await remote?.kill(); }
}
