'use strict';
// GitHub and LAN offers use the same Ed25519 trust root.
const { githubFetch, readFeed, assetURL, installerName, MAX_INSTALLER, isVersion } = require('./releases');
const { Transform } = require('node:stream');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');
const { cmpVer, readJson, writeJsonAtomic } = require('./util');

const platformId = () => `${process.platform}-${process.arch}`;

function signedText(platform, version, sha256) {
  return `lanxfer-update\n${platform}\n${version}\n${sha256}`;
}

function verify(publicKey, platform, version, sha256, sig) {
  try {
    return crypto.verify(null, Buffer.from(signedText(platform, version, sha256)), publicKey, Buffer.from(String(sig || ''), 'base64'));
  } catch (_) {
    return false;
  }
}

class Updater extends EventEmitter {
  constructor({ engine, dir, version, platform, publicKey, install, request = githubFetch }) {
    super();
    this.engine = engine;
    this.dir = dir;
    this.version = version;
    this.platform = platform || platformId();
    this.publicKey = publicKey;
    this.install = install || null; // (platform, file) => void; restarts into the new version
    this.status = { state: 'idle', progress: 0, version: '', from: '', message: '' };
    this.cache = null;
    this.cacheAt = 0;
    this.request = request;
    this.feedFile = path.join(dir, 'feed.json');
    this.remote = null;
    this.checkedAt = 0;
    this.checking = false;
    this.checkError = '';
    const cached = readJson(this.feedFile, null);
    if (cached && cached.checkedAt <= Date.now()) {
      try { this.useFeed(cached.feed, cached.checkedAt); } catch (_) {}
    }
  }

  // ---------- the local cache ----------
  get manifestFile() { return path.join(this.dir, 'manifest.json'); }

  manifest() {
    let mtime = 0;
    try { mtime = fs.statSync(this.manifestFile).mtimeMs; } catch (_) {}
    if (!this.cache || mtime !== this.cacheAt) {
      const m = readJson(this.manifestFile, { packages: {} });
      const ok = Object.create(null);
      for (const [p, pkg] of Object.entries(m.packages || {})) {
        if (!pkg || typeof pkg.file !== 'string' || !isVersion(pkg.version)) continue;
        const file = path.join(this.dir, path.basename(pkg.file));
        if (!fs.existsSync(file)) continue;
        if (!verify(this.publicKey, p, pkg.version, pkg.sha256, pkg.sig)) continue; // never share what we would not install
        ok[p] = { ...pkg, path: file };
      }
      this.cache = ok;
      this.cacheAt = mtime;
    }
    return this.cache;
  }

  // offers: what this device can hand to others, announced in every hello.
  offers() {
    return Object.entries(this.manifest()).map(([p, pkg]) => ({ p, v: pkg.version }));
  }

  useFeed(feed, checkedAt) {
    const pkg = feed?.packages?.[this.platform];
    if (!pkg || !isVersion(pkg.version) || pkg.file !== installerName(this.platform, pkg.version) ||
        !Number.isSafeInteger(pkg.size) || pkg.size < 1 || pkg.size > MAX_INSTALLER ||
        !/^[a-f0-9]{64}$/.test(pkg.sha256) ||
        !verify(this.publicKey, this.platform, pkg.version, pkg.sha256, pkg.sig)) {
      throw new Error('当前平台的更新清单或签名无效');
    }
    this.remote = cmpVer(pkg.version, this.version) > 0
      ? { version: pkg.version, peerName: 'GitHub', pkg } : null;
    this.checkedAt = checkedAt;
  }

  async check() {
    if (this.checking || ['downloading', 'installing'].includes(this.status.state)) return;
    this.checking = true;
    this.checkError = '';
    this.setStatus({ state: 'idle', message: '' });
    try {
      const feed = await readFeed(this.request);
      this.useFeed(feed, Date.now());
      writeJsonAtomic(this.feedFile, { feed, checkedAt: this.checkedAt });
    } catch (err) {
      this.checkError = '检查失败，请稍后重试。' + (err.message || '');
    } finally {
      this.checking = false;
      this.setStatus({});
    }
  }

  // At the same version prefer a verified GitHub offer. Offline LAN sharing remains independent.
  bestOffer() {
    let best = this.remote;
    for (const peer of this.engine.peers.values()) {
      if (!this.engine.lanOnline(peer) || !Array.isArray(peer.updates)) continue;
      for (const o of peer.updates) {
        if (!o || !isVersion(o.v) || o.p !== this.platform || cmpVer(o.v, this.version) <= 0) continue;
        if (!best || cmpVer(o.v, best.version) > 0) best = { version: String(o.v), peerId: peer.id, peerName: peer.name, addr: peer.addr };
      }
    }
    return best;
  }

  publicStatus() {
    const offer = this.bestOffer();
    const own = this.manifest();
    return {
      ...this.status,
      current: this.version, checking: this.checking, checkError: this.checkError, checkedAt: this.checkedAt,
      platform: this.platform,
      offer: offer ? { version: offer.version, from: offer.peerName, peerId: offer.peerId } : null,
      sharing: Object.entries(own).map(([p, pkg]) => ({ platform: p, version: pkg.version, size: pkg.size })),
    };
  }

  setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.publicStatus());
  }

  // store keeps a verified installer, replacing an older one for the same platform.
  async store(platform, version, srcFile, sha256, sig, name) {
    await fsp.mkdir(this.dir, { recursive: true });
    const m = readJson(this.manifestFile, { packages: {} });
    m.packages = m.packages || {};
    const old = m.packages[platform];
    if (old && cmpVer(old.version, version) > 0) throw new Error('缓存中已有更新的版本');
    const file = path.basename(name || srcFile);
    const dest = path.join(this.dir, file);
    if (path.resolve(srcFile) !== path.resolve(dest)) {
      await fsp.rm(dest, { force: true });
      await fsp.rename(srcFile, dest).catch(async () => { await fsp.copyFile(srcFile, dest); await fsp.rm(srcFile, { force: true }); });
    }
    const size = (await fsp.stat(dest)).size;
    if (old && old.file && path.basename(old.file) !== file) await fsp.rm(path.join(this.dir, path.basename(old.file)), { force: true }).catch(() => {});
    m.packages[platform] = { version, file, size, sha256, sig, added: Date.now() };
    writeJsonAtomic(this.manifestFile, m);
    this.cache = null;
  }

  // ---------- serving ----------
  serve(platform, req, res) {
    const pkg = this.manifest()[platform];
    if (!pkg) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"no package"}'); return; }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': pkg.size,
      'X-LanXfer-Version': pkg.version,
      'X-LanXfer-Sha256': pkg.sha256,
      'X-LanXfer-Sig': pkg.sig,
      'X-LanXfer-Name': path.basename(pkg.file),
    });
    const rs = fs.createReadStream(pkg.path, { highWaterMark: 1 << 20 });
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  }

  // ---------- updating this computer ----------
  async update() {
    if (this.checking || this.status.state === 'downloading' || this.status.state === 'installing') return;
    const offer = this.bestOffer();
    if (!offer) throw new Error('当前没有可用更新');
    this.setStatus({ state: 'downloading', progress: 0, version: offer.version, from: offer.peerName, message: '' });
    let file;
    try {
      file = await this.download(offer);
    } catch (e) {
      this.setStatus({ state: 'error', message: e.message });
      throw e;
    }
    if (!this.install) {
      this.setStatus({ state: 'ready', progress: 1 });
      return file;
    }
    this.setStatus({ state: 'installing', progress: 1 });
    try {
      await this.install(this.platform, file);
    } catch (e) {
      this.setStatus({ state: 'error', message: e.message });
      throw e;
    }
    return file;
  }

  async download(offer) {
    const platform = this.platform;
    const version = offer.version;
    const name = installerName(platform, version);
    const controller = new AbortController();
    let timer;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 45000);
    };
    reset();
    const tmp = path.join(this.dir, crypto.randomUUID() + '.part');
    try {
      const opts = { signal: controller.signal };
      const res = offer.pkg ? await this.request(assetURL(platform, version), opts)
        : await fetch('http://' + offer.addr + '/v1/update/' + platform, { ...opts, redirect: 'error' });
      if (res.status !== 200) throw new Error('无法下载更新包（HTTP ' + res.status + '）');
      const pkg = offer.pkg || {
        version: res.headers.get('x-lanxfer-version'),
        sha256: res.headers.get('x-lanxfer-sha256'),
        sig: res.headers.get('x-lanxfer-sig'),
        size: Number(res.headers.get('content-length')),
      };
      const { sha256, sig, size } = pkg;
      if (pkg.version !== version || cmpVer(version, this.version) <= 0 ||
          !/^[a-f0-9]{64}$/.test(sha256) || !verify(this.publicKey, platform, version, sha256, sig)) {
        throw new Error('更新包的签名或版本不对，已拒绝下载');
      }
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_INSTALLER) throw new Error('更新包大小异常');
      await fsp.mkdir(this.dir, { recursive: true });
      const hash = crypto.createHash('sha256');
      let got = 0;
      let last = 0;
      const meter = new Transform({ transform: (chunk, _, done) => {
        reset();
        got += chunk.length;
        if (got > size) return done(new Error('更新包超过声明大小'));
        hash.update(chunk);
        const now = Date.now();
        if (now - last > 200) { last = now; this.setStatus({ progress: got / size }); }
        done(null, chunk);
      } });
      await pipeline(res.body, meter, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), opts);
      if (got !== size || hash.digest('hex') !== sha256) throw new Error('更新包校验失败，已丢弃');
      await this.store(platform, version, tmp, sha256, sig, name);
      return path.join(this.dir, name);
    } finally {
      clearTimeout(timer);
      controller.abort();
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }
}

// Which platform an installer from our build is for, by its file name.
function platformOfInstaller(name) {
  const n = path.basename(name).replace(/^XYZ-/, '');
  let m = /^LanXfer-(\d+\.\d+\.\d+(?:-[\w.]+)?)-(arm64|x64)\.dmg$/.exec(n);
  if (m) return { platform: `darwin-${m[2]}`, version: m[1] };
  m = /^LanXfer-Setup-(\d+\.\d+\.\d+(?:-[\w.]+)?)\.exe$/.exec(n);
  if (m) return { platform: 'win32-x64', version: m[1] };
  return null;
}

module.exports = { Updater, platformId, signedText, verify, platformOfInstaller };
