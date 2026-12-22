'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');
const U = require('./util');
const netinfo = require('./netinfo');
const { Discovery } = require('./discovery');
const { createServer, send } = require('./server');

const UDP_PORT = Number(process.env.LANXFER_UDP_PORT) || 17791;
const LAN_TTL = 25000;     // a device is on the LAN while we hear from it this often
const PARALLEL = 4;        // files of one batch in flight at the same time
const STALE_IN = 90000;    // an incoming batch with no data this long has been abandoned
const agent = new http.Agent({ keepAlive: true, maxSockets: 12, keepAliveMsecs: 10000 });

class Engine extends EventEmitter {
  constructor({ config, history, version, clipboard }) {
    super();
    this.config = config;
    this.history = history;
    this.version = version;
    this.clipboard = clipboard || null;
    this.port = config.get('port');
    this.peers = new Map();    // id -> live info
    this.outRt = new Map();    // item key -> runtime of an outgoing batch
    this.inRt = new Map();     // batch id -> runtime of an incoming LAN batch
    this.queues = new Map();   // peer id -> item keys in sending order
    this.pumping = new Set();
    this.reserved = new Set(); // file names promised to running transfers
    this.dirty = new Set();
    this.flushTimer = null;
    this.metaTimer = null;
    this.speeds = new Map();
    this.relay = null;
    this.updater = null;
    this.lanBlocked = false; // macOS "Local Network" privacy is refusing our connections
  }

  // call is requestJson that also notices when macOS is blocking the local network.
  async call(addr, method, urlPath, body, opts) {
    const t = Date.now();
    const ip = addr.split(':')[0];
    const remote = !ip.startsWith('127.') && !netinfo.ips().includes(ip); // talking to ourselves proves nothing
    try {
      const r = await requestJson(addr, method, urlPath, body, opts);
      if (remote) this.setLanBlocked(false);
      return r;
    } catch (e) {
      if (!remote) throw e;
      if (e.status) this.setLanBlocked(false);
      else if (process.platform === 'darwin' && e.code === 'EHOSTUNREACH' && Date.now() - t < 200 && netinfo.sameSubnet(addr.split(':')[0])) {
        // A real unreachable neighbour takes seconds (ARP); an instant refusal is the privacy setting.
        this.setLanBlocked(true);
      }
      throw e;
    }
  }

  setLanBlocked(v) {
    if (this.lanBlocked === v) return;
    this.lanBlocked = v;
    this.emit('log', v ? 'local network access is blocked by macOS' : 'local network access ok');
    this.emitMeta();
  }

  // ---------- lifecycle ----------
  async start() {
    try { this.config.ensureSaveDir(); } catch (_) {}
    this.server = createServer(this);
    this.port = await listen(this.server, this.config.get('port'));
    this.discovery = new Discovery({ port: UDP_PORT, hello: () => this.helloInfo() });
    this.discovery.on('hello', (msg, ip) => this.seenLan(msg, ip));
    this.discovery.on('bye', (msg) => this.goneLan(msg.id));
    this.discovery.on('log', (m) => this.emit('log', m));
    this.discovery.start();
    this.probeTimer = setInterval(() => this.probeKnown(), 10000);
    setTimeout(() => this.probeKnown(), 600);
    this.tickTimer = setInterval(() => this.tick(), 1000);
    if (this.relay) this.relay.start();
  }

  stop() {
    clearInterval(this.probeTimer);
    clearInterval(this.tickTimer);
    if (this.discovery) this.discovery.stop();
    if (this.relay) this.relay.stop();
    for (const [, rt] of this.outRt) for (const r of rt.reqs) r.destroy();
    for (const [, rt] of this.inRt) for (const r of rt.reqs) r.destroy();
    this.history.saveNow();
    this.config.saveNow();
    try { this.server.close(); } catch (_) {}
  }

  // ---------- who we are ----------
  helloInfo() {
    return {
      app: 'lanxfer', proto: 1, id: this.config.get('id'), name: this.config.get('name'),
      os: process.platform, arch: process.arch, version: this.version, port: this.port,
      ask: this.config.get('prefs').confirmReceive,
      updates: this.updater ? this.updater.offers() : [],
    };
  }

  selfInfo() {
    return {
      id: this.config.get('id'), name: this.config.get('name'), os: process.platform, arch: process.arch,
      version: this.version, port: this.port, ips: netinfo.ips(), saveDir: this.config.get('saveDir'),
      migratedFrom: this.config.get('migratedFrom'),
    };
  }

  // ---------- devices ----------
  lanOnline(p) { return !!(p && p.addr && Date.now() - p.lanSeen < LAN_TTL); }

  seenLan(msg, ip) {
    if (!msg || !U.validId(msg.id) || !Number.isInteger(msg.port) || msg.port < 1 || msg.port > 65535 || msg.id === this.config.get('id')) return;
    const now = Date.now();
    let p = this.peers.get(msg.id);
    const wasOnline = this.lanOnline(p);
    if (!p) { p = { id: msg.id, lanSeen: 0, relaySeen: 0 }; this.peers.set(p.id, p); }
    const addr = `${ip}:${Number(msg.port) || this.port}`;
    // A device on several networks says hello from each; stay on one address while it works.
    if (!p.addr || !wasOnline || now - (p.addrSeen || 0) > 8000 || p.addr === addr ||
        (netinfo.sameSubnet(ip) && !netinfo.sameSubnet(p.addr.split(':')[0]))) {
      p.addr = addr;
      p.addrSeen = now;
    }
    const updates = Array.isArray(msg.updates) ? msg.updates.slice(0, 8).filter((u) => u && typeof u.p === 'string' && typeof u.v === 'string') : [];
    const updatesKey = updates.map((u) => u.p + '@' + u.v).join(',');
    const changed = p.name !== msg.name || p.version !== msg.version || !wasOnline || p.updatesKey !== updatesKey;
    Object.assign(p, {
      name: String(msg.name || '未命名').slice(0, 60), os: String(msg.os || '').slice(0, 20), arch: msg.arch, version: String(msg.version || '').slice(0, 30),
      lanSeen: now, ask: msg.ask === true, updates, updatesKey,
    });
    this.remember(p);
    if (changed) this.emitMeta();
  }

  onHttpHello(from, ip) {
    if (from && from.id) this.seenLan(from, ip);
  }

  // markUnreachable takes a device off the LAN list right away when it stops answering.
  markUnreachable(id) {
    this.goneLan(id);
  }

  goneLan(id) {
    const p = this.peers.get(id);
    if (p && p.lanSeen) {
      p.lanSeen = 0;
      if (!this.routeFor(id)) this.failQueued(id);
      this.emitMeta();
    }
  }

  // remember keeps a device in the list after it goes away.
  remember(p) {
    if (!U.validId(p.id)) return;
    const devices = this.config.get('devices');
    const d = devices[p.id] || {};
    const now = Date.now();
    if (d.name !== p.name || d.os !== p.os || d.version !== p.version || now - (d.lastSeen || 0) > 60000) {
      devices[p.id] = { ...d, name: p.name, os: p.os, version: p.version, lastSeen: now };
      this.config.set('devices', devices);
    }
  }

  peerName(id) {
    const d = this.config.get('devices')[id];
    const p = this.peers.get(id);
    return (d && d.alias) || (p && p.name) || (d && d.name) || '未知设备';
  }

  peerList() {
    const devices = this.config.get('devices');
    const withHistory = new Set();
    for (const it of this.history.items.values()) withHistory.add(it.peerId);
    const ids = new Set([...this.peers.keys(), ...Object.keys(devices)]);
    const out = [];
    const now = Date.now();
    for (const id of ids) {
      if (id === this.config.get('id')) continue;
      const p = this.peers.get(id);
      const d = devices[id] || {};
      const lan = this.lanOnline(p);
      const relayFresh = !!(this.relay && this.relay.fresh(id));
      const lastSeen = Math.max(d.lastSeen || 0, (p && p.lanSeen) || 0, (p && p.relaySeen) || 0);
      if (!lan && !relayFresh && !withHistory.has(id) && now - lastSeen > 30 * 86400e3) continue;
      if (!p && !d.name) continue;
      out.push({
        id,
        name: d.alias || (p && p.name) || d.name,
        realName: (p && p.name) || d.name,
        alias: d.alias || '',
        os: (p && p.os) || d.os || '',
        version: (p && p.version) || d.version || '',
        addr: lan ? p.addr : '',
        route: this.routeFor(id),
        lastSeen,
      });
    }
    out.sort((a, b) => (!!b.route - !!a.route) || (b.lastSeen - a.lastSeen));
    return out;
  }

  // addPeer reaches a device by address, for networks where broadcasts do not get through.
  async addPeer(input) {
    let s = String(input || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!s) throw new Error('请输入对方的 IP 地址');
    if (!/:\d+$/.test(s)) s += ':' + 17790;
    const info = await this.call(s, 'POST', '/v1/hello', this.helloInfo(), { timeout: 4000 }).catch((e) => {
      throw new Error(`连不上 ${s}：${netMessage(e)}。请确认对方打开了 XYZ LanXfer，并且在同一个网络里。`);
    });
    if (!info || info.app !== 'lanxfer') throw new Error('对方不是 LanXfer 1.x');
    if (info.id === this.config.get('id')) throw new Error('这是本机的地址');
    this.seenLan(info, s.split(':')[0]);
    const known = this.config.get('knownAddrs').filter((a) => a !== s && a + ':17790' !== s);
    known.push(s.endsWith(':17790') ? s.slice(0, -6) : s);
    this.config.set('knownAddrs', known.slice(-30));
    return { id: info.id, name: info.name };
  }

  probeKnown() {
    const known = this.config.get('knownAddrs') || [];
    const online = new Set([...this.peers.values()].filter((p) => this.lanOnline(p)).map((p) => p.addr.split(':')[0]));
    const mine = new Set(netinfo.ips());
    for (let a of known) {
      if (!/:\d+$/.test(a)) a += ':17790';
      if (online.has(a.split(':')[0]) || mine.has(a.split(':')[0])) continue;
      this.call(a, 'POST', '/v1/hello', this.helloInfo(), { timeout: 2500 })
        .then((info) => { if (info && info.app === 'lanxfer') this.seenLan(info, a.split(':')[0]); })
        .catch(() => {});
    }
  }

  forgetPeer(id) {
    const devices = this.config.get('devices');
    delete devices[id];
    this.config.set('devices', devices);
    this.clearHistory(id);
    this.emitMeta();
  }

  setAlias(id, alias) {
    const devices = this.config.get('devices');
    devices[id] = { ...(devices[id] || {}), alias: String(alias || '').trim().slice(0, 40) };
    this.config.set('devices', devices);
    this.emitMeta();
  }

  // ---------- routing ----------
  routeFor(peerId) {
    const p = this.peers.get(peerId);
    const rc = this.config.get('relay');
    const lan = this.lanOnline(p);
    const rel = !!(this.relay && this.relay.fresh(peerId));
    const mode = rc.enabled && rc.target ? rc.mode : 'lan';
    if (mode === 'lan') return lan ? 'lan' : null;
    if (mode === 'relay') return rel ? 'relay' : null;
    return lan ? 'lan' : rel ? 'relay' : null;
  }

  onlineTargets(ids) {
    const targets = [...new Set(ids)].filter(id => id !== this.config.get('id') && this.routeFor(id));
    if (!targets.length) throw new Error('对方已离线，未发送。请等对方上线后再试。');
    return targets;
  }

  // ---------- items to the window ----------
  touch(item, persist = true) {
    this.dirty.add(item.key);
    if (persist) this.history.put(item);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 120);
  }

  progress(item) {
    this.dirty.add(item.key);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    this.flushTimer = null;
    const list = [];
    for (const k of this.dirty) {
      const it = this.history.get(k);
      if (it) list.push(it);
    }
    this.dirty.clear();
    if (list.length) this.emit('items', list);
  }

  emitMeta() {
    if (this.metaTimer) return;
    this.metaTimer = setTimeout(() => { this.metaTimer = null; this.emit('meta'); }, 100);
  }

  removeItem(key) {
    const it = this.history.get(key);
    if (!it) return;
    if (it.state === 'running' || it.state === 'waiting') this.cancel(key);
    this.history.remove(key);
    this.emit('removed', [key]);
  }

  clearHistory(peerId) {
    const gone = [];
    for (const it of this.history.list()) {
      if (peerId && it.peerId !== peerId) continue;
      if (it.state === 'running' || it.state === 'waiting') continue;
      this.history.items.delete(it.key);
      gone.push(it.key);
    }
    this.history.save();
    if (gone.length) this.emit('removed', gone);
  }

  // ---------- periodic ----------
  tick() {
    const now = Date.now();
    for (const it of this.history.items.values()) {
      if (it.type !== 'batch' || it.state !== 'running') continue;
      const s = this.speeds.get(it.key);
      if (!s) { this.speeds.set(it.key, { b: it.doneBytes, t: now }); continue; }
      const dt = (now - s.t) / 1000;
      if (dt < 0.8) continue;
      const inst = Math.max(0, (it.doneBytes - s.b) / dt);
      it.speed = it.speed ? it.speed * 0.5 + inst * 0.5 : inst;
      s.b = it.doneBytes;
      s.t = now;
      this.progress(it);
    }
    for (const k of this.speeds.keys()) {
      const it = this.history.get(k);
      if (!it || it.state !== 'running') this.speeds.delete(k);
    }
    // devices that went quiet
    let changed = false;
    for (const p of this.peers.values()) {
      const route = this.routeFor(p.id);
      if (p.lastRoute !== route) { p.lastRoute = route; changed = true; }
      if (!route) this.failQueued(p.id);
    }
    if (changed) this.emitMeta();
    // incoming batches the sender abandoned
    for (const [id, rt] of this.inRt) {
      if (!rt.finished && rt.reqs.size === 0 && now - rt.lastActivity > STALE_IN) {
        this.incomingFinish(id, { abandoned: true }).catch(() => {});
      }
    }
  }

  // ---------- sending files ----------
  // sendPaths turns dropped or picked paths into batches: one per folder, one for all loose files.
  async sendPaths(peerIds, paths, opts = {}) {
    const targets = this.onlineTargets(peerIds);
    const groups = await scanTop(paths);
    if (!groups.length) throw new Error('没有可以发送的文件');
    const keys = [];
    for (const peerId of this.onlineTargets(targets)) {
      for (const g of groups) keys.push(this.createOut(peerId, g, opts));
      this.pump(peerId);
    }
    this.config.set('lastTarget', peerIds.length === 1 ? peerIds[0] : this.config.get('lastTarget'));
    return keys;
  }

  createOut(peerId, g, opts) {
    const id = U.randomId(8);
    const key = 'out:' + id;
    const item = {
      key, id, type: 'batch', dir: 'out', peerId, peerName: this.peerName(peerId), kind: g.kind, name: g.name,
      fileCount: g.files ? g.files.length : 0, bytes: g.bytes || 0, doneBytes: 0, doneFiles: 0, failedCount: 0, errors: [],
      state: 'waiting', stage: g.kind === 'folder' ? 'scanning' : '', note: '', message: '', time: Date.now(),
      route: '', clip: !!opts.clip, paths: g.srcPaths, speed: 0,
    };
    const rt = { files: g.files || [], emptyDirs: [], cancelled: false, reqs: new Set(), procs: new Set() };
    rt.ready = (g.kind === 'folder' ? walkFolder(g.srcPaths[0]) : Promise.resolve(null)).then((res) => {
      if (res) {
        rt.files = res.files;
        rt.emptyDirs = res.emptyDirs;
        item.fileCount = res.files.length;
        item.bytes = res.bytes;
        item.stage = '';
        this.touch(item);
      }
    });
    this.outRt.set(key, rt);
    if (!this.queues.has(peerId)) this.queues.set(peerId, []);
    this.queues.get(peerId).push(key);
    this.touch(item);
    return key;
  }

  failQueued(peerId) {
    const queue = this.queues.get(peerId);
    if (!queue) return;
    for (const key of queue.splice(0)) {
      const item = this.history.get(key);
      const rt = this.outRt.get(key);
      if (item?.state !== 'waiting' || !rt) continue;
      rt.cancelled = true;
      this.finishOut(item, rt, 'error', '对方已离线，未发送');
    }
  }

  async pump(peerId) {
    if (this.pumping.has(peerId)) return;
    this.pumping.add(peerId);
    try {
      const q = this.queues.get(peerId) || [];
      for (;;) {
        while (q.length && (!this.history.get(q[0]) || this.history.get(q[0]).state !== 'waiting')) q.shift();
        if (!q.length) break;
        const key = q[0];
        const item = this.history.get(key);
        const rt = this.outRt.get(key);
        if (!rt) { q.shift(); continue; }
        await rt.ready.catch(() => {});
        if (rt.cancelled) { if (q[0] === key) q.shift(); continue; }
        if (!rt.files.length && !rt.emptyDirs.length) {
          this.finishOut(item, rt, 'error', '这个文件夹是空的');
          q.shift();
          continue;
        }
        q.shift();
        const route = this.routeFor(peerId);
        if (!route) {
          this.finishOut(item, rt, 'error', '对方已离线，未发送');
          continue;
        }
        try {
          if (route === 'lan') await this.lanSend(item, rt);
          else await this.relay.sendBatch(item, rt);
        } catch (e) {
          if (rt.cancelled) continue;
          this.finishOut(item, rt, 'error', e.message || String(e));
        }
      }
    } finally {
      this.pumping.delete(peerId);
    }
  }

  finishOut(item, rt, state, message, note) {
    item.state = state;
    item.stage = '';
    item.message = message || '';
    item.note = note || '';
    item.speed = 0;
    item.endedAt = Date.now();
    if (item.startedAt) item.elapsed = (item.endedAt - item.startedAt) / 1000;
    if (state !== 'running' && rt) {
      for (const r of rt.reqs) r.destroy();
      this.outRt.delete(item.key);
    }
    this.touch(item);
  }

  async checkLan(peerId) {
    const peer = this.peers.get(peerId);
    if (!this.lanOnline(peer)) throw new Error('对方已离线，未发送');
    // Discovery can outlive a peer, and another device may have taken over its address.
    const addr = peer.addr;
    const info = await this.call(addr, 'GET', '/v1/info', undefined, { timeout: 3000 });
    if (info.app !== 'lanxfer' || info.id !== peerId || !this.lanOnline(peer) || addr !== peer.addr) {
      throw new Error('设备已离线或地址已变更，未发送');
    }
    return { addr, ask: info.ask };
  }

  async lanSend(item, rt) {
    item.state = 'running';
    item.route = 'lan';
    item.note = '';
    item.message = '';
    item.startedAt = Date.now();
    item.doneBytes = 0;
    item.doneFiles = 0;
    item.peerName = this.peerName(item.peerId);
    this.touch(item);
    let addr;
    try {
      const target = await this.checkLan(item.peerId);
      if (rt.cancelled) return;
      addr = target.addr;
      item.stage = target.ask ? 'confirming' : '';
      this.touch(item);
      await this.call(addr, 'POST', '/v1/batch', {
        from: this.helloInfo(), id: item.id, name: item.name, kind: item.kind, bytes: item.bytes, clip: item.clip,
        files: rt.files.map((f) => ({ rel: f.rel, size: f.size, mtime: f.mtime })), emptyDirs: rt.emptyDirs,
      }, { timeout: 60000 });
      item.stage = '';
      this.touch(item);
    } catch (e) {
      if (!e.status) {
        this.markUnreachable(item.peerId);
        throw new Error(netMessage(e));
      }
      throw new Error(e.message);
    }
    const failed = [];
    let next = 0;
    let fatal = null;
    const worker = async () => {
      while (!rt.cancelled && !fatal && next < rt.files.length) {
        const f = rt.files[next++];
        try {
          await this.lanPutFile(addr, item, rt, f);
          item.doneFiles++;
          this.progress(item);
        } catch (e) {
          if (rt.cancelled) return;
          if (e.fatal) { fatal = e; for (const r of rt.reqs) r.destroy(); return; }
          failed.push(`${f.rel}：${e.message}`);
          item.failedCount = failed.length;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, rt.files.length || 1) }, worker));
    if (rt.cancelled) return;
    if (fatal && fatal.peerCancelled) {
      this.finishOut(item, rt, 'cancelled', '', '对方取消了');
      return;
    }
    await requestJson(addr, 'POST', `/v1/batch/${item.id}/finish`, { failed: failed.length, cancelled: false }, { timeout: 10000 }).catch(() => {});
    if (fatal) {
      this.finishOut(item, rt, 'error', fatal.message);
      return;
    }
    item.errors = failed.slice(0, 30);
    item.failedCount = failed.length;
    if (failed.length) this.finishOut(item, rt, 'error', `${failed.length} 个文件没发出去`);
    else this.finishOut(item, rt, 'done');
  }

  // lanPutFile streams one file, picking up where it stopped if the connection drops.
  async lanPutFile(addr, item, rt, f) {
    let lastErr = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (rt.cancelled) throw new Error('已取消');
      let offset = 0;
      if (attempt > 0) {
        await U.sleep(Math.min(8000, 800 * attempt));
        if (rt.cancelled) throw new Error('已取消');
        try {
          const st = await requestJson(addr, 'GET', `/v1/batch/${item.id}/file/${f.i}`, undefined, { timeout: 5000 });
          offset = Math.min(f.size, Number(st.received) || 0);
        } catch (e) {
          if (e.status === 404) throw Object.assign(new Error('对方已经不在接收这批文件了'), { fatal: true });
          lastErr = e;
          continue;
        }
      }
      item.doneBytes += offset - (f.sent || 0);
      f.sent = offset;
      try {
        await putFile(addr, `/v1/batch/${item.id}/file/${f.i}`, f, offset, rt, (n) => {
          f.sent += n;
          item.doneBytes += n;
          this.progress(item);
        });
        return;
      } catch (e) {
        if (rt.cancelled) throw e;
        if (e.local) throw new Error(e.code === 'ENOENT' ? '文件不见了' : e.code === 'EACCES' || e.code === 'EPERM' ? '没有权限读取' : e.message);
        if (e.status === 409) throw Object.assign(new Error('对方取消了'), { fatal: true, peerCancelled: true });
        if (e.status === 404) throw Object.assign(new Error('对方已经不在接收这批文件了'), { fatal: true });
        if (e.status === 507) throw Object.assign(new Error(e.message || '对方磁盘满了'), { fatal: true });
        if (e.status === 416) { lastErr = e; continue; }
        if (e.status && e.status < 500) throw new Error(e.message);
        lastErr = e;
      }
    }
    throw Object.assign(new Error(netMessage(lastErr) || '连接断开了'), { fatal: true });
  }

  cancel(key) {
    const item = this.history.get(key);
    if (!item) return;
    if (item.type === 'text') {
      if (item.state === 'waiting') {
        item.state = 'cancelled';
        this.touch(item);
        const p = this.peers.get(item.peerId);
        if (item.sending && item.route === 'lan' && p?.addr) requestJson(p.addr, 'POST', '/v1/batch/' + item.id + '/cancel', { from: this.helloInfo() }, { timeout: 4000 }).catch(() => {});
      }
      return;
    }
    if (item.dir === 'out') {
      const rt = this.outRt.get(key);
      if (item.stage === 'onRelay' && this.relay) return this.relay.withdraw(item);
      if (item.state !== 'running' && item.state !== 'waiting') return;
      const wasRunning = item.state === 'running';
      if (rt) {
        rt.cancelled = true;
        for (const r of rt.reqs) r.destroy();
        for (const p of rt.procs) { try { p.kill(); } catch (_) {} }
      }
      this.finishOut(item, rt, 'cancelled', '', '已取消');
      if (wasRunning && item.route === 'lan') {
        const p = this.peers.get(item.peerId);
        if (p && p.addr) requestJson(p.addr, 'POST', `/v1/batch/${item.id}/cancel`, { from: this.helloInfo() }, { timeout: 4000 }).catch(() => {});
      }
      return;
    }
    // incoming
    if (item.route === 'relay' && this.relay) return this.relay.cancelDownload(item);
    const rt = this.inRt.get(item.id);
    if (rt) this.cancelIncoming(item, rt, '已取消', true);
  }

  async retry(key) {
    const item = this.history.get(key);
    if (!item || item.dir !== 'out' || !['error', 'cancelled'].includes(item.state)) return;
    this.onlineTargets([item.peerId]);
    if (item.type === 'text') {
      this.sendText([item.peerId], item.text);
      this.removeItem(key);
      return;
    }
    const paths = (item.paths || []).filter(U.exists);
    if (!paths.length) throw new Error('原来的文件已经不在了');
    await this.sendPaths([item.peerId], paths, { clip: item.clip });
    this.removeItem(key);
  }

  // ---------- sending text ----------
  sendText(peerIds, text) {
    const keys = [];
    for (const peerId of this.onlineTargets(peerIds)) {
      const id = U.randomId(8);
      const item = {
        key: 'out:' + id, id, type: 'text', dir: 'out', peerId, peerName: this.peerName(peerId), text: String(text),
        time: Date.now(), state: 'waiting', route: '', note: '',
      };
      this.touch(item);
      keys.push(item.key);
      this.deliverText(item.key);
    }
    return keys;
  }

  async deliverText(key) {
    const item = this.history.get(key);
    if (!item || item.state !== 'waiting' || item.sending) return;
    const route = this.routeFor(item.peerId);
    if (!route) {
      item.state = 'error';
      item.message = '对方已离线，未发送';
      this.touch(item);
      return;
    }
    item.sending = true;
    item.route = route;
    try {
      if (route === 'lan') {
        const { addr } = await this.checkLan(item.peerId);
        if (item.state === 'cancelled') return;
        await this.call(addr, 'POST', '/v1/text', { from: this.helloInfo(), id: item.id, text: item.text, time: item.time }, { timeout: 60000 });
        if (item.state === 'cancelled') return;
        item.state = 'done';
        item.route = 'lan';
        item.note = '';
      } else {
        await this.relay.sendText(item);
        if (item.state === 'cancelled') return;
        item.state = 'done';
        item.route = 'relay';
        item.stage = 'onRelay';
        item.note = '';
      }
    } catch (e) {
      if (item.state === 'cancelled') return;
      if (!e.status && route === 'lan') this.markUnreachable(item.peerId);
      item.state = 'error';
      item.note = '';
      item.message = e.status ? e.message : netMessage(e);
    } finally {
      delete item.sending;
      this.touch(item);
    }
  }

  // ---------- receiving ----------
  async authorizeReceive({ body, remote, type, route, res }) {
    const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };
    const paused = () => route === 'lan' && this.config.get('prefs').lanPaused;
    if (paused()) reject(403, '对方暂停了局域网接收');
    if (!this.config.get('prefs').confirmReceive) return;
    if (this.prompting) reject(429, '对方正在确认另一个传输，请稍后重试');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    res?.once('close', () => controller.abort());
    this.prompting = { id: body.id, remote, route, controller };
    try {
      const ok = await this.confirmReceive?.({ type, body, remote, signal: controller.signal });
      if (!ok || controller.signal.aborted || paused()) reject(403, '对方未接受此次传输');
    } finally {
      clearTimeout(timer);
      this.prompting = null;
    }
  }

  receiveDir(fromName) {
    const base = this.config.get('saveDir');
    return this.config.get('prefs').perDeviceFolder ? path.join(base, U.cleanName(fromName || '未知设备')) : base;
  }

  async incomingText(body, route) {
    const from = body.from || {};
    const id = String(body.id || '');
    if (!/^[0-9a-f]{4,64}$/i.test(id)) throw Object.assign(new Error('bad id'), { status: 400 });
    const key = 'in:' + id;
    if (this.history.get(key)) return this.history.get(key);
    const item = {
      key, id, type: 'text', dir: 'in', peerId: from.id, peerName: this.peerName(from.id) || from.name,
      text: String(body.text || '').slice(0, 1 << 20), time: Date.now(), sentAt: body.time || 0, state: 'done', route,
    };
    if (from.id && from.name) this.remember({ id: from.id, name: from.name, os: from.os, version: from.version });
    if (this.config.get('prefs').autoClip && this.clipboard) {
      try { this.clipboard.writeText(item.text); item.copied = true; } catch (_) {}
    }
    this.touch(item);
    this.emit('received', item);
    return item;
  }

  // prepareIncoming decides where every file of a batch will be saved.
  async prepareIncoming(body, route) {
    const from = body.from || {};
    const id = String(body.id || '');
    if (!/^[0-9a-f]{4,64}$/i.test(id)) throw Object.assign(new Error('bad id'), { status: 400 });
    const list = Array.isArray(body.files) ? body.files : [];
    const kind = ['file', 'files', 'folder'].includes(body.kind) ? body.kind : 'files';
    const baseDir = this.receiveDir(this.peerName(from.id) || from.name);
    await fsp.mkdir(baseDir, { recursive: true }).catch((e) => {
      throw Object.assign(new Error('接收文件夹不能写入：' + e.message), { status: 500 });
    });
    if (list.some(f => !Number.isSafeInteger(f?.size) || f.size < 0)) throw Object.assign(new Error('文件大小无效'), { status: 400 });
    const bytes = list.reduce((s, f) => s + Math.max(0, Number(f.size) || 0), 0);
    try {
      const st = await fsp.statfs(baseDir);
      const free = Number(st.bavail) * Number(st.bsize);
      if (free && free < bytes + (64 << 20)) {
        throw Object.assign(new Error(`对方磁盘空间不够（还剩 ${U.fmtSize(free)}，需要 ${U.fmtSize(bytes)}）`), { status: 507 });
      }
    } catch (e) { if (e.status) throw e; }

    const reservedHere = [];
    const reserve = (dir, name) => {
      const p = U.uniquePath(dir, name, this.reserved);
      reservedHere.push(p.toLowerCase());
      return p;
    };
    let root = null;
    const files = [];
    if (kind === 'folder') {
      root = reserve(baseDir, U.cleanName(body.name || '文件夹'));
      const used = new Set();
      list.forEach((f, i) => {
        const segs = U.cleanRel(f.rel) || [U.cleanName(path.basename(String(f.rel || 'file')))];
        let dest = path.join(root, ...segs);
        if (!dest.startsWith(root + path.sep)) dest = path.join(root, U.cleanName(path.basename(String(f.rel))));
        if (used.has(dest.toLowerCase())) dest = U.uniquePath(path.dirname(dest), path.basename(dest), used);
        used.add(dest.toLowerCase());
        files.push({ i, rel: String(f.rel), size: Math.max(0, Number(f.size) || 0), mtime: Number(f.mtime) || 0, dest, recv: 0, done: false });
      });
    } else {
      list.forEach((f, i) => {
        const dest = reserve(baseDir, U.cleanName(path.basename(String(f.rel || 'file'))));
        files.push({ i, rel: String(f.rel), size: Math.max(0, Number(f.size) || 0), mtime: Number(f.mtime) || 0, dest, recv: 0, done: false });
      });
    }
    for (const f of files) f.tmp = path.join(path.dirname(f.dest), '.lx-' + U.randomId(12) + '.lxpart');
    const emptyDirs = root ? (Array.isArray(body.emptyDirs) ? body.emptyDirs : []).map((d) => U.cleanRel(d)).filter(Boolean).map((s) => path.join(root, ...s)) : [];
    const name = kind === 'folder' ? path.basename(root) : kind === 'file' && files[0] ? path.basename(files[0].dest) : String(body.name || '文件');
    const item = {
      key: 'in:' + id, id, type: 'batch', dir: 'in', peerId: from.id, peerName: this.peerName(from.id) || from.name, kind,
      name, origName: String(body.name || ''), fileCount: files.length, bytes, doneBytes: 0, doneFiles: 0, failedCount: 0, errors: [],
      state: 'running', stage: '', note: '', message: '', time: Date.now(), startedAt: Date.now(), route, clip: !!body.clip,
      paths: root ? [root] : files.map((f) => f.dest).slice(0, 2000), speed: 0,
    };
    if (from.id && from.name) this.remember({ id: from.id, name: from.name, os: from.os, version: from.version });
    const rt = { key: item.key, files, emptyDirs, root, reservedHere, reqs: new Set(), cancelled: false, finished: false, lastActivity: Date.now() };
    return { item, rt };
  }

  async incomingOffer(body, route) {
    if (this.inRt.has(body.id)) return { ok: true };
    if (this.history.get('in:' + body.id)) throw Object.assign(new Error('这批文件已经收过了'), { status: 409 });
    const { item, rt } = await this.prepareIncoming(body, route);
    this.inRt.set(item.id, rt);
    this.touch(item);
    this.emit('incoming', item);
    return { ok: true };
  }

  async incomingFile(id, i, offset, req, res) {
    const rt = this.inRt.get(id);
    const drain = (status, body) => { req.resume(); send(res, status, body); };
    if (!rt) return drain(404, { error: '这批文件已经不在接收了' });
    if (rt.cancelled) return drain(409, { error: '对方取消了' });
    const f = rt.files[i];
    if (!f) return drain(400, { error: 'bad file index' });
    const item = this.history.get(rt.key);
    rt.lastActivity = Date.now();
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > f.size ||
        Number(req.headers['content-length']) !== f.size - offset) return drain(400, { error: '文件长度错误' });
    if (f.writing) return drain(409, { error: '正在写入这个文件' });
    if (f.done) return drain(200, { ok: true, received: f.size });
    f.writing = true;
    try {
      return await this.writeIncoming(rt, item, f, offset, req, res, drain);
    } finally { f.writing = false; }
  }

  async writeIncoming(rt, item, f, offset, req, res, drain) {
    let current = 0;
    try { current = (await fsp.stat(f.tmp)).size; } catch (_) {}
    if (offset > 0 && offset !== current) return drain(416, { error: 'offset', received: current });
    item.doneBytes += offset - f.recv;
    f.recv = offset;
    try { await fsp.mkdir(path.dirname(f.dest), { recursive: true }); } catch (e) { return drain(500, { error: '不能创建文件夹：' + e.message }); }
    if (rt.cancelled || rt.finished) return drain(409, { error: '传输已结束' });
    const ws = fs.createWriteStream(f.tmp, { flags: offset > 0 ? 'a' : 'w', highWaterMark: 1 << 20 });
    rt.reqs.add(req);
    req.on('data', (c) => {
      f.recv += c.length;
      item.doneBytes += c.length;
      rt.lastActivity = Date.now();
      this.progress(item);
    });
    try {
      await pipeline(req, ws);
    } catch (e) {
      rt.reqs.delete(req);
      if (e.code === 'ENOSPC') {
        send(res, 507, { error: '对方磁盘满了' });
        this.cancelIncoming(item, rt, '磁盘满了', false, 'error');
      } else if (!res.headersSent && !res.destroyed) send(res, rt.cancelled ? 409 : 500, { error: e.message });
      return;
    }
    rt.reqs.delete(req);
    rt.lastActivity = Date.now();
    if (rt.cancelled) { fsp.rm(f.tmp, { force: true }).catch(() => {}); return send(res, 409, { error: '已取消' }); }
    if (f.recv !== f.size) {
      if (f.recv > f.size) { await fsp.rm(f.tmp, { force: true }).catch(() => {}); f.recv = 0; }
      return send(res, 400, { error: '数据不完整', received: f.recv });
    }
    try {
      await this.settleFile(f);
    } catch (e) {
      return send(res, 500, { error: '保存失败：' + e.message });
    }
    item.doneFiles++;
    this.progress(item);
    send(res, 200, { ok: true, received: f.size });
  }

  // settleFile moves a finished .lxpart into place.
  async settleFile(f) {
    let dest = f.dest;
    if (U.exists(dest)) dest = U.uniquePath(path.dirname(dest), path.basename(dest));
    await fsp.rename(f.tmp, dest);
    f.dest = dest;
    f.done = true;
    if (f.mtime > 0) fsp.utimes(dest, new Date(), new Date(f.mtime)).catch(() => {});
  }

  incomingFileStatus(id, i) {
    const rt = this.inRt.get(id);
    if (!rt) throw Object.assign(new Error('这批文件已经不在接收了'), { status: 404 });
    if (rt.cancelled) throw Object.assign(new Error('已取消'), { status: 409 });
    const f = rt.files[i];
    if (!f) throw Object.assign(new Error('bad index'), { status: 400 });
    if (f.done) return { received: f.size };
    let size = 0;
    try { size = fs.statSync(f.tmp).size; } catch (_) {}
    return { received: size };
  }

  async incomingFinish(id, body = {}) {
    const rt = this.inRt.get(id);
    if (!rt) return { ok: false };
    const item = this.history.get(rt.key);
    rt.finished = true;
    this.inRt.delete(id);
    for (const d of rt.emptyDirs) await fsp.mkdir(d, { recursive: true }).catch(() => {});
    const missing = rt.files.filter((f) => !f.done);
    for (const f of missing) await fsp.rm(f.tmp, { force: true }).catch(() => {});
    for (const k of rt.reservedHere) this.reserved.delete(k);
    if (!rt.root) item.paths = rt.files.filter((f) => f.done).map((f) => f.dest).slice(0, 2000);
    if (item.kind === 'file' && rt.files[0] && rt.files[0].done) item.name = path.basename(rt.files[0].dest);
    item.failedCount = missing.length;
    item.errors = missing.slice(0, 30).map((f) => f.rel);
    item.endedAt = Date.now();
    item.elapsed = (item.endedAt - item.startedAt) / 1000;
    item.speed = 0;
    item.doneBytes = rt.files.reduce((s, f) => s + (f.done ? f.size : 0), 0);
    if (body.cancelled) { item.state = 'cancelled'; item.note = '对方取消了'; }
    else if (!missing.length) item.state = 'done';
    else {
      item.state = 'error';
      item.message = body.abandoned ? '连接中断了' : `${missing.length} 个文件没有收到`;
    }
    this.touch(item);
    if (item.doneFiles > 0 && item.state !== 'cancelled') this.afterReceive(item);
    return { ok: true, state: item.state };
  }

  cancelIncoming(item, rt, note, notify, state = 'cancelled') {
    rt.cancelled = true;
    rt.finished = true;
    for (const r of rt.reqs) r.destroy();
    this.inRt.delete(item.id);
    for (const f of rt.files) if (!f.done) fsp.rm(f.tmp, { force: true }).catch(() => {});
    for (const k of rt.reservedHere) this.reserved.delete(k);
    item.state = state;
    if (state === 'error') item.message = note; else item.note = note;
    item.speed = 0;
    item.endedAt = Date.now();
    this.touch(item);
    if (notify) {
      const p = this.peers.get(item.peerId);
      if (p && p.addr) requestJson(p.addr, 'POST', `/v1/batch/${item.id}/cancel`, { from: this.helloInfo() }, { timeout: 4000 }).catch(() => {});
    }
  }

  cancelFromPeer(id, body = {}) {
    const out = this.history.get('out:' + id);
    if (out && (out.state === 'running' || out.state === 'waiting')) {
      const rt = this.outRt.get(out.key);
      if (rt) { rt.cancelled = true; for (const r of rt.reqs) r.destroy(); }
      this.finishOut(out, rt, 'cancelled', '', '对方取消了');
    }
    const rt = this.inRt.get(id);
    if (rt) this.cancelIncoming(this.history.get(rt.key), rt, '对方取消了', false);
  }

  // afterReceive puts pasted things in the clipboard and lets the app announce the arrival.
  afterReceive(item) {
    const prefs = this.config.get('prefs');
    if (item.clip && prefs.autoClip && this.clipboard && item.paths && item.paths.length) {
      try {
        this.clipboard.writeFiles(item.paths);
        item.copied = true;
        this.touch(item);
      } catch (_) {}
    }
    this.emit('received', item);
  }

  unreadCount() {
    const lastRead = this.config.get('lastRead');
    let n = 0;
    for (const it of this.history.items.values()) {
      if (it.dir !== 'in' || it.state === 'running') continue;
      if (it.time > (lastRead[it.peerId] || 0)) n++;
    }
    return n;
  }

  markRead(peerId) {
    const lastRead = { ...this.config.get('lastRead') };
    const now = Date.now();
    if (peerId === 'all') {
      for (const it of this.history.items.values()) if (it.peerId) lastRead[it.peerId] = now;
    } else if (peerId) lastRead[peerId] = now;
    this.config.set('lastRead', lastRead);
  }
}

// ---------- helpers ----------
function listen(server, port) {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const attempt = (p) => {
      const onErr = (e) => {
        server.removeListener('listening', onOk);
        if (e.code === 'EADDRINUSE' && tries++ < 8) attempt(p + 1);
        else reject(e);
      };
      const onOk = () => { server.removeListener('error', onErr); resolve(server.address().port); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(p, '0.0.0.0');
    };
    attempt(port);
  });
}

function requestJson(addr, method, urlPath, body, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const [host, port] = splitAddr(addr);
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host, port, method, path: urlPath, agent,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
        else reject(Object.assign(new Error(json.error || `HTTP ${res.statusCode}`), { status: res.statusCode, body: json }));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(data);
  });
}

function putFile(addr, urlPath, f, offset, rt, onBytes) {
  return new Promise((resolve, reject) => {
    const [host, port] = splitAddr(addr);
    const len = Math.max(0, f.size - offset);
    const req = http.request({
      host, port, method: 'PUT', path: urlPath, agent,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': len, 'X-Offset': offset },
    });
    rt.reqs.add(req);
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      rt.reqs.delete(req);
      if (err) reject(err); else resolve(val);
    };
    req.setTimeout(60000, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
        if (res.statusCode === 200) finish(null, json);
        else finish(Object.assign(new Error(json.error || `HTTP ${res.statusCode}`), { status: res.statusCode, body: json }));
      });
      res.on('error', (e) => finish(e));
    });
    req.on('error', (e) => finish(e));
    if (len === 0) { req.end(); return; }
    const rs = fs.createReadStream(f.src, { start: offset, end: f.size - 1, highWaterMark: 1 << 20 });
    rs.on('data', (c) => onBytes(c.length));
    rs.on('error', (e) => { e.local = true; req.destroy(); finish(e); });
    rs.pipe(req);
  });
}

function splitAddr(addr) {
  const i = String(addr).lastIndexOf(':');
  return [addr.slice(0, i), Number(addr.slice(i + 1))];
}

function netMessage(e) {
  if (!e) return '';
  switch (e.code) {
    case 'ECONNREFUSED': return '对方的 XYZ LanXfer 没有在运行';
    case 'ETIMEDOUT': return '连接超时';
    case 'EHOSTUNREACH': case 'ENETUNREACH': return '连不上对方';
    case 'ECONNRESET': case 'EPIPE': return '连接断开了';
    default: return e.message || String(e);
  }
}

// scanTop sorts what the user picked into batches without walking folders yet.
async function scanTop(paths) {
  const loose = [];
  const groups = [];
  for (const p of paths) {
    let st;
    try { st = await fsp.stat(p); } catch (_) { continue; }
    if (st.isDirectory()) {
      groups.push({ kind: 'folder', name: path.basename(p).normalize('NFC'), srcPaths: [p], files: null, bytes: 0 });
    } else if (st.isFile() && !U.JUNK.test(path.basename(p))) {
      loose.push({ rel: path.basename(p).normalize('NFC'), size: st.size, mtime: Math.round(st.mtimeMs), src: p });
    }
  }
  if (loose.length) {
    loose.forEach((f, i) => { f.i = i; });
    const first = loose[0].rel;
    groups.push({
      kind: loose.length === 1 ? 'file' : 'files',
      name: loose.length === 1 ? first : `${first} 等 ${loose.length} 个文件`,
      srcPaths: loose.map((f) => f.src),
      files: loose,
      bytes: loose.reduce((s, f) => s + f.size, 0),
    });
  }
  return groups;
}

async function walkFolder(root) {
  const files = [];
  const emptyDirs = [];
  let bytes = 0;
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    let count = 0;
    for (const e of entries) {
      if (U.JUNK.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const r = rel ? rel + '/' + e.name.normalize('NFC') : e.name.normalize('NFC');
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      let st = null;
      if (e.isSymbolicLink()) {
        try { st = await fsp.stat(full); isFile = st.isFile(); isDir = false; } catch (_) { continue; }
      }
      if (isDir) { count++; await walk(full, r); }
      else if (isFile) {
        try { st = st || await fsp.stat(full); } catch (_) { continue; }
        files.push({ i: files.length, rel: r, size: st.size, mtime: Math.round(st.mtimeMs), src: full });
        bytes += st.size;
        count++;
      }
    }
    if (!count && rel) emptyDirs.push(rel);
  };
  await walk(root, '');
  return { files, emptyDirs, bytes };
}

module.exports = { Engine, requestJson, netMessage, UDP_PORT };
