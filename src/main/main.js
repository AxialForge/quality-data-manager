'use strict';
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const { Store } = require('./db');
const { Settings } = require('./settings');
const { importBatch } = require('./pipeline/importBatch');
const { exportRows } = require('./pipeline/exportYear');

let win, store, settings;

// Expand a mix of file and folder paths into the .xlsx/.xlsm files inside them,
// walking folders recursively. Lets the user drop a whole month/week tree.
function expandToXlsx(paths) {
  const out = [];
  const visit = (p) => {
    let st; try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) { for (const name of fs.readdirSync(p)) visit(path.join(p, name)); }
    else if (/\.xlsx$|\.xlsm$/i.test(p)) out.push(p);
  };
  for (const p of paths) visit(p);
  return out;
}

function dataDir() {
  // Store location is a setting so it can live on the P: drive (shared year store).
  const s = new Settings(app.getPath('userData'));
  const configured = s.rules().behavior?.storeDir;
  const dir = configured && configured.trim() ? configured : app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 900, minHeight: 600,
    backgroundColor: '#0f1216',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

let integrity = null; // result of the launch-time integrity check, surfaced in the UI

app.whenReady().then(() => {
  settings = new Settings(app.getPath('userData'));
  store = new Store(path.join(dataDir(), 'qcpull.db'), { journalMode: settings.rules().behavior?.journalMode });
  // Auto integrity check on every launch — catch a corrupt store early.
  integrity = store.integrityCheck();
  createWindow();
  // Push the result once the renderer is ready to receive it.
  win.webContents.on('did-finish-load', () => win?.webContents.send('integrity:result', integrity));
  setupUpdater();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (store) store.close(); if (process.platform !== 'darwin') app.quit(); });

// ---- Standard updater (same mechanism as jdot-utilities). Offline unless invoked. ----
function setupUpdater() {
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.on('update-available', (i) => win?.webContents.send('update:available', i?.version));
    autoUpdater.on('update-not-available', () => win?.webContents.send('update:none'));
    autoUpdater.on('error', (e) => win?.webContents.send('update:error', String(e)));
    autoUpdater.on('update-downloaded', () => win?.webContents.send('update:downloaded'));
    ipcMain.handle('update:check', async () => { await autoUpdater.checkForUpdates(); return true; });
    ipcMain.handle('update:download', async () => { await autoUpdater.downloadUpdate(); return true; });
    ipcMain.handle('update:install', () => autoUpdater.quitAndInstall());
  } catch {
    ipcMain.handle('update:check', async () => ({ unavailable: true }));
  }
}

// ---------------------------- IPC ----------------------------

// Drag-drop / folder-pick hands us file AND folder paths; expand folders
// recursively, then stream each QC file through the pipeline. Files are read
// one at a time (lazily, via readBuffer) so a drop of thousands of files never
// loads every workbook into memory at once, and a progress event is pushed to
// the renderer after each file so the UI shows real progress instead of a
// spinner that looks frozen.
ipcMain.handle('import:run', async (_e, filePaths) => {
  const paths = expandToXlsx(filePaths);
  const files = paths.map((p) => ({ name: path.basename(p), path: p }));

  // Announce the total up front so the renderer can size its progress bar.
  win?.webContents.send('import:progress', { done: 0, total: files.length, file: null });

  const rules = settings.rules();
  const res = await importBatch(files, {
    rules,
    committedRowKeys: store.getCommittedRowKeys(),
    importedFileHashes: store.getImportedFileHashes(),
    readBuffer: (f) => fs.readFileSync(f.path),
    onProgress: (p) => win?.webContents.send('import:progress', p)
  });

  // Persist the batch. Clean rows commit (or stage, if auto-commit is off).
  const batchId = store.newBatch(res.summary);
  const byHash = {};
  for (const r of res.staged) byHash[r._sourceHash] = (byHash[r._sourceHash] || { name: r._sourceFile, hash: r._sourceHash, rowCount: 0 }), byHash[r._sourceHash].rowCount++;
  store.recordFiles(Object.values(byHash));

  // When auto-commit is off AND this batch produced quarantined rows, hold the
  // clean rows too so the whole batch can be reviewed before anything commits.
  const holdClean = !rules.behavior?.autoCommitCleanBatch && res.summary.quarantined > 0;
  const staged = res.staged.map((r) => ({
    ...r,
    status: r.status === 'commit' && holdClean ? 'hold' : r.status
  }));
  store.insertRows(staged, batchId);

  const summary = {
    ...res.summary,
    committed: holdClean ? 0 : res.summary.committed,
    held: holdClean ? res.summary.committed : 0
  };
  return {
    summary, skippedFiles: res.skippedFiles,
    quarantined: store.getQuarantined().length,
    held: store.getHeld().length
  };
});

// Pick one or more folders to import (walked recursively by import:run).
ipcMain.handle('import:pickFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose a folder of QC files', properties: ['openDirectory', 'multiSelections']
  });
  return canceled ? [] : filePaths;
});

ipcMain.handle('review:list', () => store.getQuarantined());
ipcMain.handle('review:approve', (_e, id, note) => { store.approveRow(id, note); return true; });
ipcMain.handle('review:reject', (_e, id) => { store.setRowStatus(id, 'rejected'); return true; });
ipcMain.handle('review:update', (_e, id, fields) => { store.updateRow(id, fields); return true; });

// Held clean rows (batch-review gate)
ipcMain.handle('review:held', () => store.getHeld());
ipcMain.handle('review:commitHeld', () => store.commitHeld());

// Rejected rows — restore or permanently delete
ipcMain.handle('review:rejectedList', () => store.getRejected());
ipcMain.handle('review:restore', (_e, id) => { store.setRowStatus(id, 'quarantined'); return true; });
ipcMain.handle('review:purge', (_e, id) => store.purgeRow(id));

ipcMain.handle('data:stats', () => store.stats());
ipcMain.handle('data:clear', () => store.clearAll());

// The dedup key is configured in Settings by display name ("Part Number"); the
// store works in column names ("part_number"). Map settings → columns so the
// Data tab's duplicate detection matches what Review/importBatch consider a
// duplicate. Unknown names are snake-cased as a best effort.
const DEDUP_DISPLAY_TO_COL = {
  'date': 'date', 'time': 'time', 'shift': 'shift', 'forge order': 'forge_order',
  'press line': 'press_line', 'part number': 'part_number', 'heat code': 'heat_code',
  'initials': 'initials', 'notes': 'notes'
};
function dedupColsFromSettings() {
  const f = settings.rules().behavior?.dedupKeyFields;
  const list = Array.isArray(f) && f.length ? f : ['Date', 'Time', 'Forge Order', 'Part Number', 'Press Line'];
  return list.map((n) => DEDUP_DISPLAY_TO_COL[String(n).trim().toLowerCase()] || String(n).trim().toLowerCase().replace(/\s+/g, '_'));
}

// Searchable, issue-aware browse of committed rows (Data tab). Duplicate
// detection uses the same key fields as import/Review.
ipcMain.handle('data:list', (_e, query) => store.listCommitted({ ...(query || {}), dedupFields: dedupColsFromSettings() }));
// All committed row ids matching a filter — backs "select all matching" for culling.
ipcMain.handle('data:ids', (_e, query) => store.committedIds({ ...(query || {}), dedupFields: dedupColsFromSettings() }));
// Cull selected committed rows (Data tab) — recoverable: they move to the
// rejected list, restorable or purgeable from Review.
ipcMain.handle('data:cull', (_e, ids) => store.cullRows(ids));
// Permanently delete rows (rejected-list purge / "purge all") — irreversible.
ipcMain.handle('data:purge', (_e, ids) => store.deleteRows(ids));

// App identity for the About tab (offline — just the packaged version/name).
ipcMain.handle('app:info', () => ({ name: app.getName(), version: app.getVersion() }));

// Integrity: return the launch-time result, or re-run on demand (Settings button).
ipcMain.handle('integrity:get', () => integrity);
ipcMain.handle('integrity:run', () => (integrity = store.integrityCheck()));

// How many committed rows fall in [from, to] (either bound may be null = open).
// includeAllowed=false drops auto-allowed (e.g. duplicate) rows from the count.
ipcMain.handle('data:countRange', (_e, from, to, includeAllowed = true) =>
  store.countCommittedByRange(from, to, { includeAllowed }));

// Export committed rows in a date range to xlsx/csv with a descriptive filename.
// includeAllowed controls whether auto-allowed (duplicate) rows are exported.
ipcMain.handle('export:range', async (_e, { from, to, baseName, formats, includeAllowed = true }) => {
  const rows = store.getCommittedByRange(from, to, { includeAllowed });
  if (!rows.length) return { count: 0, empty: true };
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose export folder', properties: ['openDirectory', 'createDirectory']
  });
  if (canceled || !filePaths.length) return { canceled: true };
  const written = await exportRows(rows, { baseName: baseName || 'QC_Pull', outDir: filePaths[0], formats });
  return { written, count: rows.length };
});

ipcMain.handle('settings:get', () => settings.rules());
ipcMain.handle('settings:save', (_e, partial) => settings.save(partial));
ipcMain.handle('settings:reset', () => settings.reset());
