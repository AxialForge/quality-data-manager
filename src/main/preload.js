'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('qc', {
  // resolve dropped File objects to absolute paths, then run the pipeline
  pathForFile: (file) => webUtils.getPathForFile(file),
  import: (filePaths) => ipcRenderer.invoke('import:run', filePaths),
  pickFolder: () => ipcRenderer.invoke('import:pickFolder'),

  review: {
    list: () => ipcRenderer.invoke('review:list'),
    approve: (id, note) => ipcRenderer.invoke('review:approve', id, note),
    reject: (id) => ipcRenderer.invoke('review:reject', id),
    update: (id, fields) => ipcRenderer.invoke('review:update', id, fields),
    held: () => ipcRenderer.invoke('review:held'),
    commitHeld: () => ipcRenderer.invoke('review:commitHeld'),
    rejected: () => ipcRenderer.invoke('review:rejectedList'),
    restore: (id) => ipcRenderer.invoke('review:restore', id),
    purge: (id) => ipcRenderer.invoke('review:purge', id)
  },

  data: {
    years: () => ipcRenderer.invoke('data:years'),
    stats: () => ipcRenderer.invoke('data:stats'),
    countRange: (from, to, includeAllowed) => ipcRenderer.invoke('data:countRange', from, to, includeAllowed),
    list: (query) => ipcRenderer.invoke('data:list', query),
    ids: (query) => ipcRenderer.invoke('data:ids', query),
    deleteRows: (ids) => ipcRenderer.invoke('data:deleteRows', ids),
    exportRange: (opts) => ipcRenderer.invoke('export:range', opts),
    clear: () => ipcRenderer.invoke('data:clear')
  },

  app: {
    info: () => ipcRenderer.invoke('app:info')
  },

  integrity: {
    get: () => ipcRenderer.invoke('integrity:get'),
    run: () => ipcRenderer.invoke('integrity:run'),
    on: (cb) => ipcRenderer.on('integrity:result', (_e, r) => cb(r))
  },

  // Live import progress (large drops stream file-by-file).
  onImportProgress: (cb) => ipcRenderer.on('import:progress', (_e, p) => cb(p)),

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (partial) => ipcRenderer.invoke('settings:save', partial),
    reset: () => ipcRenderer.invoke('settings:reset')
  },

  updates: {
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    on: (channel, cb) => ipcRenderer.on(channel, (_e, ...a) => cb(...a))
  }
});
