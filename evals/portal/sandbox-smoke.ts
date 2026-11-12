import { Sandbox } from 'e2b';

// A first look at an E2B sandbox for the portal trial (13 Nov 2026): how long it takes to start, what is inside, whether Chrome and Node are there, what is reachable.
// Run: node --env-file=.env --experimental-transform-types evals/portal/sandbox-smoke.ts
const t0 = Date.now();
const sbx = await Sandbox.create({ timeoutMs: 5 * 60_000 });
console.log(`created in ${Date.now() - t0} ms (id ${sbx.sandboxId.slice(0, 8)}...)`);
try {
  const run = async (cmd: string) => { const t = Date.now(); const r = await sbx.commands.run(cmd, { timeoutMs: 120_000 }).catch((e) => ({ stdout: '', stderr: String(e?.result?.stderr ?? e).slice(0, 300), exitCode: -1 })); console.log(`$ ${cmd}  [${Date.now() - t} ms, exit ${r.exitCode}]\n${(r.stdout || r.stderr).trim().slice(0, 600)}`); };
  await run('uname -a && cat /etc/os-release | head -2');
  await run('whoami && nproc && free -m | head -2');
  await run('node --version; npm --version; python3 --version');
  await run('which google-chrome chromium chromium-browser chrome 2>&1 | head -3; ls ~/.cache/ms-playwright 2>&1 | head -3');
  await run('curl -s -o /dev/null -w "internet: HTTP %{http_code}\\n" https://example.com');
  await run('ls / | head -20; echo "files outside the sandbox are not here:"; ls /Users /mnt/c 2>&1 | head -2');
} finally { await sbx.kill(); console.log(`done in ${Date.now() - t0} ms`); }
