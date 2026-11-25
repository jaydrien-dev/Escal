// Electron shell (Session 31). NOT RUN in the build session: Electron is not installed here. It loads the same web app and starts the connector with the owner's "Do it" as a native dialog.
// Config (set once, in the app's own folder): { server, key, folders: { name: path } }. Run: cd desktop && npm install && npm start
const { app, BrowserWindow, dialog } = require('electron');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const SETUP = (path, why) => dialog.showErrorBox('Escal needs a setup file', `${why}\n\nCreate this file:\n${path}\n\nwith:\n{ "server": "http://127.0.0.1:3000", "key": "<key from Settings > Your computer>", "folders": { "app": "C:\\\\path\\\\to\\\\project" } }`);

app.whenReady().then(async () => {
  const path = process.env.ESCAL_CONFIG || join(app.getPath('userData'), 'escal.json');
  let cfg;
  try { cfg = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { SETUP(path, e.code === 'ENOENT' ? 'The setup file was not found.' : 'The setup file could not be read: ' + e.message); return app.quit(); }
  if (!cfg.server || !cfg.key || !cfg.folders) { SETUP(path, 'The setup file needs server, key and folders.'); return app.quit(); }
  const win = new BrowserWindow({ width: 1200, height: 800 });
  win.loadURL(cfg.server);
  const { runConnector } = require('./connector.cjs'); // built from ../connector/client.ts by `npm run build`
  runConnector({
    url: cfg.server.replace(/^http/, 'ws').replace(/\/$/, '') + '/connector', key: cfg.key, folders: cfg.folders,
    approve: async (job, path) => (await dialog.showMessageBox(win, { type: 'question', buttons: ['Do it', 'Not this'], defaultId: 1, cancelId: 1, title: 'Escal asks', message: job.kind === 'agent' ? `Let ${job.agent} work on "${job.folder}"?` : `List the names in "${job.folder}"?`, detail: `Folder: ${path}\nTime limit: ${job.minutes} minutes\n\n${job.brief}\n\nThe result comes back to your business in Escal as a change for you to review. Nothing is merged or published.` })).response === 0,
  });
}).catch((e) => { dialog.showErrorBox('Escal could not start', String(e && e.message || e)); app.quit(); });
