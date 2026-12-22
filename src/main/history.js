'use strict';
const path = require('path');
const { readJson, writeJsonAtomic, debounce } = require('./util');

const LIMIT = 3000;

// History keeps every file batch and text, sent or received, across restarts.
class History {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'history.json');
    this.items = new Map(); // key -> item
    const saved = readJson(this.file, null);
    const list = saved && Array.isArray(saved.items) ? saved.items : [];
    for (const it of list) {
      if (!it || !it.key) continue;
      if (it.state === 'running' || it.state === 'waiting') {
        // LanXfer was closed in the middle of it.
        it.state = 'error';
        it.stage = '';
        it.message = it.dir === 'in' ? '接收中断了' : '发送中断了，可以重新发送';
        it.speed = 0;
      }
      if (it.stage === 'onRelay' && it.dir === 'out') it.state = 'done';
      this.items.set(it.key, it);
    }
    this.save = debounce(() => this.saveNow(), 800);
  }

  get(key) { return this.items.get(key); }

  put(item) {
    this.items.set(item.key, item);
    this.save();
  }

  remove(key) {
    const ok = this.items.delete(key);
    if (ok) this.save();
    return ok;
  }

  list() { return [...this.items.values()]; }

  saveNow() {
    let list = this.list().sort((a, b) => a.time - b.time);
    if (list.length > LIMIT) {
      const drop = list.slice(0, list.length - LIMIT).filter((x) => x.state !== 'running' && x.state !== 'waiting');
      for (const x of drop) this.items.delete(x.key);
      list = this.list().sort((a, b) => a.time - b.time);
    }
    try { writeJsonAtomic(this.file, { version: 1, items: list.map(strip) }); } catch (e) { console.error('save history', e); }
  }
}

// strip leaves out fields that only matter while LanXfer runs.
function strip(it) {
  const { speed, ...rest } = it;
  return rest;
}

module.exports = { History };
