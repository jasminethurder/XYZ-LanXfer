'use strict';
// Relay: devices that are not on the same network swap files through a folder on an SSH server.
// Layout under <dir>/lanxfer2:
//   devices/<id>.json           who uses this relay, and when they last checked in (server clock)
//   box/<to>/<batch>/           a mailbox entry: files.json, data/…, meta.json (written last)
//   acks/<from>/<batch>         the receiver took it (content "ok" or "cancelled")
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const tar = require('tar-stream');
const U = require('./util');

const SYNC_IDLE = 15000;
const SYNC_BUSY = 4000;
const FRESH_SECS = 45; // allow two missed idle heartbeats

class Relay {
  constructor(engine, { askpassDir } = {}) {
    this.engine = engine;
    this.askpassDir = askpassDir || os.tmpdir();
    this.status = { state: 'off', message: '', lastSync: 0, devices: 0 };
    this.devices = new Map();     // id -> {id, name, os, version, seen}
    this.serverNow = 0;
    this.missed = new Map(); // last heartbeat that failed the preflight check
    this.session = U.randomId(12);
    this.timer = null;
    this.syncing = null;
    this.busyUntil = 0;
    this.downloading = new Set(); // batch ids being fetched
    this.handled = new Set();     // batch ids we already took
    this.ackRemovals = new Set();
    this.queue = [];
    this.pulling = false;
    this.local = process.env.LANXFER_RELAY_LOCAL === '1';
  }

  get cfg() { return this.engine.config.get('relay'); }
  get active() { const c = this.cfg; return !!(c.enabled && U.validRelay(c) && c.mode !== 'lan'); }

  start() { this.schedule(300); }
  stop() { clearTimeout(this.timer); this.timer = null; this.stopped = true; }

  configChanged() {
    this.devices.clear();
    this.missed.clear();
    this.session = U.randomId(12);
    this.status = { state: this.active ? 'connecting' : 'off', message: '', lastSync: 0, devices: 0 };
    this.engine.emitMeta();
    this.schedule(50);
  }

  schedule(ms) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => this.sync().finally(() => {
      this.schedule(Date.now() < this.busyUntil ? SYNC_BUSY : SYNC_IDLE);
    }), ms);
  }

  busy() { this.busyUntil = Date.now() + 90000; }

  fresh(id) {
    const d = this.devices.get(id);
    if (!this.active || this.status.state !== 'ok' || !U.validId(d?.session)) return false;
    // A stale device record must expire even if the next sync stalls.
    const age = this.serverNow - d.seen + (Date.now() - this.status.lastSync) / 1000;
    return age >= 0 && age < FRESH_SECS;
  }

  // Check the same receiver session before staging and before publishing the payload.
  async destination(item) {
    if (!this.fresh(item.peerId)) throw new Error('对方已离线，未发送');
    const device = this.devices.get(item.peerId);
    const { session } = device;
    const check = [
      `B=${this.base()}; TO=${U.shq(item.peerId)}; D="$B/box/$TO/"${U.shq(item.id)}`,
      'online() {',
      `  seen=$(grep -F ${U.shq('"session":"' + session + '"')} "$B/devices/$TO.json" | sed -n 's/.*"seen":\\([0-9]*\\)}$/\\1/p')`,
      `  [ -n "$seen" ] && [ "$seen" -gt "$(($(date +%s) - ${FRESH_SECS}))" ] || exit 4`,
      '}',
      'online',
    ].join('\n');
    // A recent heartbeat can be the last one before a shutdown. Require another
    // from this exact session before sending any filenames, data or text over SSH.
    const probe = [
      check,
      'start=$(date +%s)',
      'while [ "$seen" -le "$start" ]; do',
      '  [ "$(date +%s)" -lt "$((start + 22))" ] || exit 4',
      '  sleep 1',
      '  online',
      'done',
    ].join('\n');
    const cfg = this.cfg;
    item.note = '正在检查对方是否在线';
    this.engine.touch(item);
    try {
      await this.run(probe);
    } catch (err) {
      if (err.state === 'offline' && cfg === this.cfg) {
        this.missed.set(item.peerId, device);
        this.discardStale(this.devices, item.peerId);
        this.engine.emitMeta();
      }
      throw err;
    }
    if (cfg !== this.cfg || !this.active) throw new Error('中转设置已变更，未发送');
    const script = [
      check,
      `trap 'rm -rf "$D.part"' EXIT`,
      'rm -rf "$D.part" && mkdir -p "$D.part" || exit 3',
    ].join('\n');
    return { script, session };
  }

  discardStale(devices, id) {
    const d = devices.get(id);
    const missed = this.missed.get(id);
    if (!missed || !d) return;
    if (d.session === missed.session && d.seen <= missed.seen) devices.delete(id);
    else this.missed.delete(id);
  }

  // ---------- ssh ----------
  base() {
    let dir = String(this.cfg.dir || '').trim();
    if (!dir) return '"$HOME"/' + U.shq('LanXfer_relay/lanxfer2');
    if (dir === '~') return '"$HOME"/lanxfer2';
    if (dir.startsWith('~/')) return '"$HOME"/' + U.shq(dir.slice(2).replace(/\/+$/, '') + '/lanxfer2');
    return U.shq(dir.replace(/\/+$/, '') + '/lanxfer2');
  }

  sshBin() {
    if (process.platform === 'win32') {
      const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
      if (U.exists(p)) return p;
    }
    return 'ssh';
  }

  spawnRemote(script, extraEnv) {
    if (this.local) return spawn('sh', ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    const c = this.cfg;
    if (!U.validRelay(c)) throw new Error('中转地址或端口无效');
    const args = [
      '-p', String(c.port || 22), '-T',
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
      c.target, 'sh -c ' + U.shq(script),
    ];
    return spawn(this.sshBin(), args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...extraEnv } });
  }

  // run executes a shell script on the relay server and collects its output.
  run(script, { input, timeout = 30000 } = {}) {
    return new Promise((resolve, reject) => {
      let proc;
      try { proc = this.spawnRemote(script); } catch (e) { return reject(classify(e)); }
      let out = '';
      let err = '';
      const t = setTimeout(() => { proc.kill(); }, timeout);
      proc.stdout.on('data', (c) => { out += c; });
      proc.stderr.on('data', (c) => { err += c; });
      proc.on('error', (e) => { clearTimeout(t); reject(classify(e)); });
      proc.on('close', (code) => {
        clearTimeout(t);
        if (code === 0) resolve(out);
        else reject(classify(null, code, err));
      });
      proc.stdin.on('error', () => {});
      proc.stdin.end(input || '');
    });
  }

  // ---------- sync ----------
  async sync() {
    if (!this.active) {
      if (this.status.state !== 'off') { this.status = { state: 'off', message: '', lastSync: 0, devices: 0 }; this.engine.emitMeta(); }
      return;
    }
    if (this.syncing) return this.syncing;
    this.syncing = this.doSync().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  async doSync() {
    const e = this.engine;
    const me = e.config.get('id');
    if (this.status.state !== 'ok' || Date.now() - this.status.lastSync >= FRESH_SECS * 1000) {
      this.session = U.randomId(12);
    }
    const dev = { id: me, session: this.session, name: e.config.get('name'), os: process.platform, version: e.version };
    const json = JSON.stringify(dev);
    const prefix = json.slice(0, -1) + ',"seen":';
    const removals = [...this.ackRemovals];
    const script = [
      `B=${this.base()}; ME=${U.shq(me)}`,
      'mkdir -p "$B/devices" "$B/box/$ME" "$B/acks/$ME" || exit 3',
      'NOW=$(date +%s)',
      `printf '%s%s}\\n' ${U.shq(prefix)} "$NOW" > "$B/devices/$ME.tmp" && mv "$B/devices/$ME.tmp" "$B/devices/$ME.json" || exit 3`,
      ...removals.map((id) => `rm -f "$B/acks/$ME/"${U.shq(id)}`),
      'echo "N $NOW"',
      'for f in "$B"/devices/*.json; do [ -f "$f" ] && printf \'D %s\\n\' "$(cat "$f")"; done',
      'for d in "$B/box/$ME"/*; do case "$d" in *.part) continue;; esac; [ -f "$d/meta.json" ] && printf \'B %s\\n\' "$(cat "$d/meta.json")"; done',
      'for a in "$B/acks/$ME"/*; do [ -f "$a" ] && printf \'A %s %s\\n\' "${a##*/}" "$(cat "$a")"; done',
      'find "$B/box" -mindepth 2 -maxdepth 2 -mtime +14 -exec rm -rf {} + 2>/dev/null',
      'find "$B/acks" -mindepth 2 -maxdepth 2 -mtime +14 -exec rm -f {} + 2>/dev/null',
      'echo END',
    ].join('\n');
    let out;
    const before = this.status.state;
    try {
      out = await this.run(script, { timeout: 25000 });
    } catch (err) {
      this.status = { ...this.status, state: err.state, message: err.message };
      if (before !== err.state) { e.emitMeta(); e.emit('log', `relay ${err.state}: ${err.message}`); }
      return;
    }
    if (dev.session !== this.session || !this.active) return;
    for (const id of removals) this.ackRemovals.delete(id);
    const devices = new Map();
    const boxes = [];
    const acks = [];
    for (const line of out.split('\n')) {
      const tag = line.slice(0, 2);
      const rest = line.slice(2);
      try {
        if (tag === 'N ') this.serverNow = Number(rest) || 0;
        else if (tag === 'D ') { const d = JSON.parse(rest); if (U.validId(d.id) && d.id !== me) devices.set(d.id, d); }
        else if (tag === 'B ') boxes.push(JSON.parse(rest));
        else if (tag === 'A ') { const [id, ...v] = rest.split(' '); acks.push([id, v.join(' ').trim()]); }
      } catch (_) { /* a half-written file; next time */ }
    }
    const now = Date.now();
    for (const id of this.missed.keys()) this.discardStale(devices, id);
    this.devices = devices;
    for (const d of devices.values()) {
      let p = e.peers.get(d.id);
      if (!p) { p = { id: d.id, lanSeen: 0 }; e.peers.set(d.id, p); }
      if (!e.lanOnline(p)) Object.assign(p, { name: d.name, os: d.os, version: d.version });
      p.relaySeen = now - Math.max(0, this.serverNow - d.seen) * 1000;
      if (this.serverNow - d.seen < FRESH_SECS) e.remember({ id: d.id, name: p.name || d.name, os: p.os || d.os, version: p.version || d.version });
    }
    this.status = { state: 'ok', message: '', lastSync: now, devices: 0 };
    this.status.devices = [...devices.keys()].filter(id => this.fresh(id)).length;
    for (const b of boxes) this.take(b);
    for (const [id, how] of acks) this.acked(id, how);
    e.emitMeta();
  }

  // ---------- receiving ----------
  take(meta) {
    if (!meta || !U.validId(meta.from?.id) || !/^[0-9a-f]{4,64}$/i.test(meta.id) || this.downloading.has(meta.id)) return;
    const e = this.engine;
    const key = 'in:' + meta.id;
    if (this.handled.has(meta.id) || e.history.get(key)) {
      // Already have it: just tidy the mailbox.
      this.finishRemote(meta, 'ok').catch(() => {});
      return;
    }
    this.downloading.add(meta.id);
    this.queue.push(meta);
    this.busy();
    this.pullNext();
  }

  async pullNext() {
    if (this.pulling) return;
    this.pulling = true;
    try {
      while (this.queue.length) {
        const meta = this.queue.shift();
        try {
          if (meta.session !== undefined && meta.session !== this.session) {
            await this.finishRemote(meta, 'expired');
            continue;
          }
          try {
            await this.engine.authorizeReceive({ body: meta, type: meta.type, remote: 'SSH 中转', route: 'relay' });
          } catch {
            await this.finishRemote(meta, 'declined');
            continue;
          }
          if (meta.type === 'text') {
            await this.engine.incomingText({ from: meta.from, id: meta.id, text: meta.text, time: meta.time }, 'relay');
            await this.finishRemote(meta, 'ok');
          } else {
            await this.download(meta);
          }
          this.handled.add(meta.id);
        } catch (err) {
          this.engine.emit('log', 'relay pull failed: ' + err.message);
        } finally {
          this.downloading.delete(meta.id);
        }
      }
    } finally {
      this.pulling = false;
    }
  }

  async download(meta) {
    const e = this.engine;
    const dir = `B=${this.base()}; D="$B/box/"${U.shq(e.config.get('id'))}/${U.shq(meta.id)}`;
    const proc = this.spawnRemote(`${dir}; cd "$D" && tar -cf - files.json data`);
    proc.stdin.end();
    let err = '';
    proc.stderr.on('data', (c) => { err += c; });
    const extract = tar.extract();
    let item = null;
    let rt = null;
    let byRel = null;
    const finished = new Promise((resolve, reject) => {
      extract.on('entry', (header, stream, next) => {
        const name = header.name.replace(/^\.\//, '');
        if (name === 'files.json') {
          collect(stream).then(async (buf) => {
            const list = JSON.parse(buf.toString('utf8'));
            const prepared = await e.prepareIncoming({ ...meta, files: list.files, emptyDirs: list.emptyDirs }, 'relay');
            item = prepared.item;
            rt = prepared.rt;
            rt.proc = proc;
            byRel = new Map(rt.files.map((f) => [f.rel, f]));
            e.inRt.set(item.id, rt);
            e.touch(item);
            e.emit('incoming', item);
            next();
          }).catch((x) => { proc.kill(); reject(x); });
          return;
        }
        if (!rt || header.type !== 'file' || !name.startsWith('data/')) { stream.on('end', next); stream.resume(); return; }
        const f = byRel.get(name.slice(5));
        if (!f || f.done || rt.cancelled) { stream.on('end', next); stream.resume(); return; }
        if (header.size !== f.size) { stream.resume(); next(new Error('中转文件大小不符')); return; }
        try { fs.mkdirSync(path.dirname(f.dest), { recursive: true }); }
        catch (err) { stream.resume(); next(err); return; }
        const ws = fs.createWriteStream(f.tmp, { flags: 'wx', highWaterMark: 1 << 20 });
        stream.on('data', (c) => {
          f.recv += c.length;
          item.doneBytes += c.length;
          rt.lastActivity = Date.now();
          e.progress(item);
        });
        stream.pipe(ws);
        ws.on('finish', () => {
          e.settleFile(f).then(() => { item.doneFiles++; e.progress(item); next(); }, (x) => { next(x); });
        });
        ws.on('error', (x) => { stream.resume(); next(x); });
      });
      extract.on('finish', resolve);
      extract.on('error', reject);
      proc.on('error', (x) => reject(classify(x)));
      proc.on('close', (code) => { if (code !== 0) reject(rt && rt.cancelled ? new Error('已取消') : classify(null, code, err)); });
    });
    proc.stdout.pipe(extract);
    try {
      await finished;
    } catch (x) {
      if (rt && !rt.cancelled && item) {
        e.cancelIncoming(item, rt, '从中转站取文件失败：' + x.message, false, 'error');
        e.history.remove(item.key); // try again on the next sync
        e.emit('removed', [item.key]);
      }
      throw x;
    }
    if (!rt || rt.cancelled) return;
    await e.incomingFinish(item.id, {});
    await this.finishRemote(meta, 'ok');
  }

  cancelDownload(item) {
    const rt = this.engine.inRt.get(item.id);
    if (rt) {
      rt.cancelled = true;
      if (rt.proc) try { rt.proc.kill(); } catch (_) {}
      this.engine.cancelIncoming(item, rt, '已取消', false);
    }
    this.handled.add(item.id);
    this.finishRemote({ id: item.id, from: { id: item.peerId } }, 'cancelled').catch(() => {});
  }

  // finishRemote empties the mailbox entry and tells the sender how it went.
  finishRemote(meta, how) {
    const me = this.engine.config.get('id');
    const from = meta.from && meta.from.id;
    const lines = [
      `B=${this.base()}`,
      `rm -rf "$B/box/"${U.shq(me)}/${U.shq(meta.id)}`,
    ];
    if (from) lines.push(`mkdir -p "$B/acks/"${U.shq(from)} && printf %s ${U.shq(how)} > "$B/acks/"${U.shq(from)}/${U.shq(meta.id)}`);
    return this.run(lines.join('\n'), { timeout: 20000 });
  }

  // ---------- sending ----------
  acked(id, how) {
    const e = this.engine;
    this.ackRemovals.add(id);
    const item = e.history.get('out:' + id);
    if (!item || item.stage === 'delivered') return;
    if (how === 'expired' || how === 'declined') {
      item.state = 'error';
      item.stage = '';
      item.note = '';
      item.message = how === 'expired' ? '对方已离线，未送达' : '对方未接受此次传输';
    } else if (how === 'cancelled') {
      item.state = 'cancelled';
      item.stage = '';
      item.note = '对方取消了';
    } else {
      item.state = 'done';
      item.stage = 'delivered';
      item.note = '对方已取走';
      e.emit('delivered', item);
    }
    e.touch(item);
  }

  async sendBatch(item, rt) {
    const e = this.engine;
    item.state = 'running';
    item.route = 'relay';
    item.note = '';
    item.message = '';
    item.startedAt = Date.now();
    item.doneBytes = 0;
    item.doneFiles = 0;
    e.touch(item);
    this.busy();
    const { script, session } = await this.destination(item);
    if (rt.cancelled) return;
    item.note = '';
    e.touch(item);
    const proc = this.spawnRemote(script + '\ntar -xf - -C "$D.part" && online && mv "$D.part" "$D"');
    rt.procs.add(proc);
    let err = '';
    proc.stderr.on('data', (c) => { err += c; });
    const done = new Promise((resolve, reject) => {
      proc.on('error', (x) => reject(classify(x)));
      proc.on('close', (code) => (code === 0 ? resolve() : reject(classify(null, code, err))));
    });
    proc.stdin.on('error', () => {});
    const pack = tar.pack();
    pack.pipe(proc.stdin);
    const failed = [];
    const meta = {
      type: 'batch', session, id: item.id, from: { id: e.config.get('id'), name: e.config.get('name'), os: process.platform, version: e.version },
      kind: item.kind, name: item.name, bytes: item.bytes, fileCount: rt.files.length, clip: item.clip, time: item.time,
    };
    const packing = (async () => {
      const listing = JSON.stringify({ files: rt.files.map((f) => ({ rel: f.rel, size: f.size, mtime: f.mtime })), emptyDirs: rt.emptyDirs });
      await addEntry(pack, { name: 'files.json', mtime: new Date() }, Buffer.from(listing));
      await addEntry(pack, { name: 'data', type: 'directory', mode: 0o755 });
      for (const d of rt.emptyDirs) await addEntry(pack, { name: 'data/' + d, type: 'directory', mode: 0o755 });
      for (const f of rt.files) {
        if (rt.cancelled) throw new Error('已取消');
        try {
          await addFile(pack, f, (n) => { item.doneBytes += n; e.progress(item); });
          item.doneFiles++;
        } catch (x) {
          if (x.fatal) throw x;
          failed.push(`${f.rel}：${x.message}`);
        }
      }
      await addEntry(pack, { name: 'meta.json', mtime: new Date() }, Buffer.from(JSON.stringify(meta)));
      pack.finalize();
    })();
    try {
      await Promise.all([packing, done]);
    } catch (x) {
      try { proc.kill(); } catch (_) {}
      try { pack.destroy(); } catch (_) {}
      rt.procs.delete(proc);
      if (rt.cancelled) return;
      if (x.state === 'unreachable' || x.state === 'auth') {
        this.status = { ...this.status, state: x.state, message: x.message };
        e.emitMeta();
      }
      throw x;
    }
    rt.procs.delete(proc);
    item.errors = failed.slice(0, 30);
    item.failedCount = failed.length;
    const note = '正在等待对方取走';
    e.finishOut(item, rt, failed.length ? 'error' : 'done', failed.length ? `${failed.length} 个文件没发出去` : '', note);
    item.stage = 'onRelay';
    e.touch(item);
    this.sync();
  }

  async sendText(item) {
    const e = this.engine;
    const { script, session } = await this.destination(item);
    if (item.state === 'cancelled') return;
    const meta = {
      type: 'text', session, id: item.id, from: { id: e.config.get('id'), name: e.config.get('name'), os: process.platform, version: e.version },
      text: item.text, time: item.time,
    };
    await this.run(script + '\ncat > "$D.part/meta.json" && online && mv "$D.part" "$D"', { input: JSON.stringify(meta) });
    if (item.state === 'cancelled') return this.withdraw(item);
    this.busy();
    this.sync();
  }

  async withdraw(item) {
    const e = this.engine;
    const D = `B=${this.base()}; D="$B/box/"${U.shq(item.peerId)}/${U.shq(item.id)}`;
    try {
      const out = await this.run(`${D}; if [ -d "$D" ]; then rm -rf "$D"; echo GONE; else echo TAKEN; fi`);
      if (out.includes('GONE')) {
        item.state = 'cancelled';
        item.stage = '';
        item.note = '已撤回';
      } else {
        item.stage = 'delivered';
        item.note = '对方已经取走了';
      }
      e.touch(item);
    } catch (x) {
      throw new Error('撤回失败：' + x.message);
    }
  }

  // ---------- one-time key setup ----------
  setupCommand() {
    const c = this.cfg;
    if (!U.validRelay(c)) return '';
    const port = c.port || 22;
    if (process.platform === 'win32') {
      return `if (!(Test-Path $HOME\\.ssh\\id_ed25519)) { ssh-keygen -q -t ed25519 -N '""' -f $HOME\\.ssh\\id_ed25519 }; Get-Content $HOME\\.ssh\\id_ed25519.pub | ssh -p ${port} -o PubkeyAuthentication=no ${c.target} "umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys"`;
    }
    return `[ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519; cat ~/.ssh/id_ed25519.pub | ssh -p ${port} -o PubkeyAuthentication=no ${c.target} 'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys' && echo OK`;
  }

  // setupKey creates a key if needed and installs it on the server with the password given once.
  async setupKey(password) {
    const c = this.cfg;
    if (!U.validRelay(c)) throw new Error('先填写服务器');
    const sshDir = path.join(os.homedir(), '.ssh');
    const key = path.join(sshDir, 'id_ed25519');
    await fsp.mkdir(sshDir, { recursive: true, mode: 0o700 });
    if (!U.exists(key)) {
      await runLocal(process.platform === 'win32' ? 'ssh-keygen.exe' : 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    }
    const pub = (await fsp.readFile(key + '.pub', 'utf8')).trim();
    const helper = await this.askpassHelper();
    const remote = 'umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; K=$(cat); grep -qxF "$K" ~/.ssh/authorized_keys || printf \'%s\\n\' "$K" >> ~/.ssh/authorized_keys; echo LXOK';
    if (!U.validRelay(c)) throw new Error('中转地址或端口无效');
    const args = [
      '-p', String(c.port || 22), '-T',
      '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive',
      '-o', 'NumberOfPasswordPrompts=1', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8',
      c.target, remote,
    ];
    const env = { ...process.env, SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0', LANXFER_PW: password };
    const out = await new Promise((resolve, reject) => {
      const p = spawn(this.sshBin(), args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
      let o = '';
      let er = '';
      p.stdout.on('data', (d) => { o += d; });
      p.stderr.on('data', (d) => { er += d; });
      const t = setTimeout(() => p.kill(), 30000);
      p.on('error', (x) => { clearTimeout(t); reject(x); });
      p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(o) : reject(classify(null, code, er)); });
      p.stdin.end(pub + '\n');
    });
    if (!out.includes('LXOK')) throw new Error('服务器没有确认');
    this.schedule(50);
    return true;
  }

  async askpassHelper() {
    await fsp.mkdir(this.askpassDir, { recursive: true });
    if (process.platform === 'win32') {
      const f = path.join(this.askpassDir, 'lanxfer-askpass.cmd');
      await fsp.writeFile(f, '@echo off\r\npowershell -NoProfile -Command "[Console]::Out.Write($env:LANXFER_PW)"\r\n');
      return f;
    }
    const f = path.join(this.askpassDir, 'lanxfer-askpass.sh');
    await fsp.writeFile(f, '#!/bin/sh\nprintf \'%s\\n\' "$LANXFER_PW"\n', { mode: 0o700 });
    await fsp.chmod(f, 0o700);
    return f;
  }
}

// ---------- helpers ----------
function classify(e, code, stderr = '') {
  if (e && e.code === 'ENOENT') return Object.assign(new Error('这台电脑上找不到 ssh 命令'), { state: 'error' });
  if (e) return Object.assign(new Error(e.message), { state: 'error' });
  const s = String(stderr || '');
  if (/Permission denied|Too many authentication failures|Authentication failed/i.test(s)) {
    return Object.assign(new Error('服务器拒绝了登录'), { state: 'auth' });
  }
  if (/timed out|No route to host|Network is unreachable|Could not resolve|Connection refused|Host is down|Connection closed by|Connection reset/i.test(s)) {
    return Object.assign(new Error('连不上中转服务器'), { state: 'unreachable' });
  }
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(s)) {
    return Object.assign(new Error('服务器的身份和以前不一样（known_hosts 里的记录对不上）'), { state: 'error' });
  }
  if (code === 4) return Object.assign(new Error('对方已离线，未发送'), { state: 'offline' });
  if (code === 3) return Object.assign(new Error('服务器上的目录不能写入'), { state: 'error' });
  const last = s.trim().split('\n').pop() || `ssh 退出码 ${code}`;
  return Object.assign(new Error(last.slice(0, 200)), { state: 'error' });
}

function collect(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function addEntry(pack, header, buf) {
  return new Promise((resolve, reject) => {
    pack.entry(header, buf, (err) => (err ? reject(err) : resolve()));
  });
}

function addFile(pack, f, onBytes) {
  return new Promise((resolve, reject) => {
    let st;
    try { st = fs.statSync(f.src); } catch (x) { return reject(new Error('文件不见了')); }
    if (st.size !== f.size) f.size = st.size;
    const entry = pack.entry({ name: 'data/' + f.rel, size: f.size, mtime: new Date(f.mtime || Date.now()), mode: 0o644 }, (err) => {
      if (err) reject(Object.assign(err, { fatal: true })); else resolve();
    });
    if (f.size === 0) { entry.end(); return; }
    const rs = fs.createReadStream(f.src, { start: 0, end: f.size - 1, highWaterMark: 1 << 20 });
    rs.on('data', (c) => onBytes(c.length));
    rs.on('error', (x) => { entry.destroy(x); reject(Object.assign(x, { fatal: true })); });
    rs.pipe(entry);
  });
}

function runLocal(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} 失败（${code}）`))));
  });
}

module.exports = { Relay };
