import { Template, defaultBuildLogger } from 'e2b';
import { WORKSPACE_TEMPLATE } from './workspace.ts';

// Builds the E2B template for the helpers' own computer: Node, Python with the usual libraries, a shell with the usual tools, and a browser. Run:
//   node --env-file=.env --experimental-transform-types portals/workspace-template.ts
// No logins, keys or business data go into it; it is the same blank machine every time.
const template = Template()
  .fromNodeImage('24')
  .aptInstall(['python3', 'python3-pip', 'python3-venv', 'curl', 'wget', 'git', 'unzip', 'zip', 'jq', 'poppler-utils', 'build-essential', 'chromium', 'fonts-liberation', 'fonts-noto-cjk'])
  // Debian refuses a system-wide pip install, so the libraries live in a virtual environment that comes first on the PATH (python and pip then just work).
  .runCmd('python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir requests beautifulsoup4 lxml pandas openpyxl numpy pypdf python-docx', { user: 'root' })
  .setEnvs({ PATH: '/opt/venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' })
  .npmInstall(['playwright-core'], { g: true });

if (process.argv[1]?.endsWith('workspace-template.ts')) {
  const t0 = Date.now();
  const info = await Template.build(template, { alias: WORKSPACE_TEMPLATE, cpuCount: 2, memoryMB: 4096, onBuildLogs: defaultBuildLogger({ minLevel: 'info' }) });
  console.log(`built ${WORKSPACE_TEMPLATE} in ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(info).slice(0, 200));
}
