'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomId, readJson, writeJsonAtomic, debounce, osLabel } = require('./util');

const DEFAULT_PORT = 17790;

const DEFAULT_PREFS = {
  autoClip: false,         // texts and pasted items go straight into the clipboard
  confirmReceive: false,
  lanPaused: false,
  autoUpdate: true,
  privateNotifications: true,
  notify: true,           // system notifications for things that arrive
  sound: true,
  openAtLogin: false,
  runInBackground: true,  // closing the window keeps LanXfer receiving
  showTray: true,
  theme: 'system',        // system | light | dark
  perDeviceFolder: false, // save into a sub folder per sending device
  revealOnDone: false,
};

const DEFAULT_RELAY = { enabled: false, target: '', port: 22, dir: '', mode: 'auto' };

// oldConfig reads settings left by LanXfer 0.x so moving over keeps the name, folder and relay.
function oldConfig(appData) {
  const candidates = [path.join(appData, 'LanXfer', 'config.json')];
  for (const f of candidates) {
    const c = readJson(f, null);
    if (c && typeof c === 'object' && c.id) return c;
  }
  return null;
}

class Config {
  constructor({ dataDir, appData, downloads, port }) {
    this.file = path.join(dataDir, 'settings.json');
    this.downloads = downloads || path.join(os.homedir(), 'Downloads');
    const saved = readJson(this.file, null);
    let c = saved;
    if (!c) {
      c = {};
      const old = appData ? oldConfig(appData) : null;
      if (old) {
        c.id = old.id;
        c.name = old.name;
        c.saveDir = old.saveDir;
        c.relay = { ...DEFAULT_RELAY, ...(old.relay || {}) };
        c.knownAddrs = (old.knownAddrs || []).map((a) => String(a).replace(/:\d+$/, ''));
        c.migratedFrom = '0.x';
      }
    }
    const id = c.id || randomId(8);
    // 1.2.0 persisted 'ask' even when the user never touched the setting.
    // Preserve a pause independently, so resuming never resets the new switch.
    const { receiveMode, ...savedPrefs } = c.prefs || {};
    const prefs = { ...DEFAULT_PREFS, lanPaused: receiveMode === 'paused', ...savedPrefs };
    this.data = {
      id,
      name: c.name || (osLabel(process.platform) + ' · ' + id.slice(-4).toUpperCase()),
      saveDir: c.saveDir || path.join(this.downloads, 'LanXfer'),
      port: port || c.port || DEFAULT_PORT,
      knownAddrs: Array.isArray(c.knownAddrs) ? c.knownAddrs : [],
      prefs,
      relay: { ...DEFAULT_RELAY, ...(c.relay || {}) },
      devices: c.devices || {},      // id -> {name, os, lastSeen, alias}
      lastRead: c.lastRead || {},    // id -> ms
      window: c.window || null,
      lastTarget: c.lastTarget || null,
      migratedFrom: c.migratedFrom || null,
      welcomed: !!c.welcomed,
      lastVersion: c.lastVersion || null,
      notifiedUpdate: c.notifiedUpdate || null,
      backgroundTipShown: !!c.backgroundTipShown,
    };
    if (port) this.data.port = port;
    this.save = debounce(() => this.saveNow(), 400);
    if (!saved) this.saveNow();
  }

  get(k) { return this.data[k]; }

  set(k, v) {
    this.data[k] = v;
    this.save();
  }

  saveNow() {
    try { writeJsonAtomic(this.file, this.data); } catch (e) { console.error('save settings', e); }
  }

  ensureSaveDir() {
    fs.mkdirSync(this.data.saveDir, { recursive: true });
  }
}

module.exports = { Config, DEFAULT_PORT, DEFAULT_PREFS, DEFAULT_RELAY };
