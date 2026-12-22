'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listeners = new Map();

contextBridge.exposeInMainWorld('lx', {
  platform: process.platform,
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, fn) => {
    const wrapped = (_e, ...args) => fn(...args);
    ipcRenderer.on(channel, wrapped);
    listeners.set(fn, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  // The real path of a dropped file or folder, so LanXfer reads it from disk itself.
  pathFor: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch (_) { return ''; }
  },
});
