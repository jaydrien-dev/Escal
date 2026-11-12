import { Template, defaultBuildLogger } from 'e2b';

// Builds the E2B template for the portal trial: Node 24 (runs .ts directly), Chromium, playwright-core and the three files of the computer. Run:
//   node --env-file=.env --experimental-transform-types evals/portal/template.ts
// Built once, then every sandbox starts from it in about a second with Chrome already there.
export const TEMPLATE = 'escal-portal-trial';
const template = Template({ fileContextPath: import.meta.dirname })
  .fromNodeImage('24')
  .aptInstall(['chromium', 'fonts-liberation', 'fonts-noto-cjk'])
  .setWorkdir('/app')
  .copy(['computer.ts', 'browser.ts', 'portal.ts', 'scenarios.ts'], '/app/')
  .copy(['assets/prices.png', 'assets/scan.pdf'], '/app/assets/')
  .npmInstall(['playwright-core']);

if (process.argv[1]?.endsWith('template.ts')) {
  const t0 = Date.now();
  const info = await Template.build(template, { alias: TEMPLATE, cpuCount: 2, memoryMB: 2048, onBuildLogs: defaultBuildLogger({ minLevel: 'info' }) });
  console.log(`built ${TEMPLATE} in ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(info).slice(0, 200));
}
