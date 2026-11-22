import { Template, defaultBuildLogger } from 'e2b';
import { imageHash } from './image-hash.ts';

// Builds the E2B template for the portal trial: Node 24 (runs .ts directly), Chromium, playwright-core and the three files of the computer. Run:
//   node --env-file=.env --experimental-transform-types evals/portal/template.ts
// Built once, then every sandbox starts from it in about a second with Chrome already there.
export const TEMPLATE = 'escal-portal-trial';
const template = Template({ fileContextPath: import.meta.dirname })
  .fromNodeImage('24')
  .aptInstall(['chromium', 'fonts-liberation', 'fonts-noto-cjk'])
  .setWorkdir('/app')
  .copy(['computer.ts', 'browser.ts', 'live.ts', 'portal.ts', 'scenarios.ts'], '/app/')
  .copy(['assets/prices.png', 'assets/scan.pdf'], '/app/assets/')
  .npmInstall(['playwright-core', 'ws']);

// The desktop image (founder, 15 Nov 2026): the same computer plus a screen (Xvfb), a video grabber (ffmpeg) and a plain window manager, so the browser is a real window that can be streamed. Run:
//   node --env-file=.env --experimental-transform-types evals/portal/template.ts desktop
export const DESKTOP_TEMPLATE = 'escal-desktop';
export const SCREEN_SIZE = '1280x800';
const desktop = Template({ fileContextPath: import.meta.dirname })
  .fromNodeImage('24')
  .aptInstall(['chromium', 'fonts-liberation', 'fonts-noto-cjk', 'xvfb', 'ffmpeg', 'x11-utils', 'openbox'])
  .setWorkdir('/app')
  .copy(['computer.ts', 'browser.ts', 'live.ts', 'portal.ts', 'scenarios.ts'], '/app/')
  .copy(['assets/prices.png', 'assets/scan.pdf'], '/app/assets/')
  .npmInstall(['playwright-core', 'ws'])
  // The machine's server compiled once here (a few seconds saved at every start, which used to compile it each time).
  .runCmd('cd /app && npm install --no-save esbuild > /dev/null 2>&1 && npx esbuild computer.ts --bundle --platform=node --format=esm --outfile=computer.mjs --external:playwright-core --external:ws --log-level=warning', { user: 'root' })
  .runCmd(`echo ${imageHash()} > /app/image-hash`, { user: 'root' }) // the fingerprint of the code in this image (a snapshot is only made from an image that matches the code)
  // Warm what Chrome builds on its first start (the font cache for the big CJK font, its own caches): done once here instead of at the start of every job.
  .runCmd('fc-cache -f; chromium --no-sandbox --headless=new --disable-gpu --dump-dom about:blank > /dev/null 2>&1; true', { user: 'root' });

if (process.argv[1]?.endsWith('template.ts') && process.argv[2] === 'desktop') {
  const t0 = Date.now();
  const info = await Template.build(desktop, { alias: DESKTOP_TEMPLATE, cpuCount: 4, memoryMB: 4096, onBuildLogs: defaultBuildLogger({ minLevel: 'info' }) });
  console.log(`built ${DESKTOP_TEMPLATE} in ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(info).slice(0, 200));
} else if (process.argv[1]?.endsWith('template.ts')) {
  const t0 = Date.now();
  const info = await Template.build(template, { alias: TEMPLATE, cpuCount: 2, memoryMB: 2048, onBuildLogs: defaultBuildLogger({ minLevel: 'info' }) });
  console.log(`built ${TEMPLATE} in ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(info).slice(0, 200));
}
