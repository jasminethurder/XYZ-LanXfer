'use strict';
process.env.LANXFER_UDP_PORT = '27791'; // stay off the real discovery port
// Headless end-to-end test: two engines on this computer send files, folders and text to each other.
// Run with: node scripts/test-transfer.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { Config } = require('../src/main/config');
const { History } = require('../src/main/history');
const { Engine } = require('../src/main/engine');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lanxfer-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEngine(name, port) {
  const dataDir = path.join(root, name, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const config = new Config({ dataDir, downloads: path.join(root, name, 'Downloads'), port });
  config.data.name = name;
  config.data.prefs.autoClip = true;
  const history = new History(dataDir);
  const clips = [];
  const clipboard = { writeText: (t) => clips.push(['text', t]), writeFiles: (p) => clips.push(['files', p]) };
  const e = new Engine({ config, history, version: '1.0.0-test', clipboard });
  e.clips = clips;
  return e;
}

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function waitFor(fn, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error('timed out waiting for ' + what);
}

(async () => {
  const a = makeEngine('Alpha', 27790);
  const b = makeEngine('Beta', 27800);
  await a.start();
  await b.start();
  console.log('ports', a.port, b.port);
  const received = [];
  b.on('received', (it) => received.push(it));

  // manual add (discovery may or may not reach across two sockets on one machine)
  const info = await a.addPeer('127.0.0.1:' + b.port);
  assert.strictEqual(info.name, 'Beta');
  await waitFor(() => b.peerList().find((p) => p.id === a.config.get('id')), 5000, 'b to know a');
  console.log('✓ manual add, both sides know each other');

  // source material: a folder with nested files, an empty dir, junk, and a big file
  const src = path.join(root, 'src');
  const folder = path.join(src, '项目 资料');
  fs.mkdirSync(path.join(folder, 'sub/deeper'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(folder, '.DS_Store'), 'junk');
  fs.writeFileSync(path.join(folder, 'sub/b.bin'), crypto.randomBytes(300 * 1024));
  fs.writeFileSync(path.join(folder, 'sub/deeper/空.txt'), '');
  const big = path.join(src, 'big.bin');
  fs.writeFileSync(big, crypto.randomBytes(64 * 1024 * 1024));
  const small = path.join(src, 'note.md');
  fs.writeFileSync(small, '# note');

  const bId = b.config.get('id');
  const t0 = Date.now();
  const keys = await a.sendPaths([bId], [folder, big, small]);
  assert.strictEqual(keys.length, 2, 'one folder batch + one loose batch');
  await waitFor(() => keys.every((k) => a.history.get(k).state === 'done'), 30000, 'sends done');
  const secs = (Date.now() - t0) / 1000;
  await waitFor(() => received.length === 2, 5000, 'received events');
  const saveDir = b.config.get('saveDir');
  assert.strictEqual(sha(path.join(saveDir, '项目 资料', 'sub/b.bin')), sha(path.join(folder, 'sub/b.bin')));
  assert.strictEqual(fs.readFileSync(path.join(saveDir, '项目 资料', 'a.txt'), 'utf8'), 'hello');
  assert.ok(fs.existsSync(path.join(saveDir, '项目 资料', 'empty')), 'empty dir created');
  assert.ok(fs.existsSync(path.join(saveDir, '项目 资料', 'sub/deeper/空.txt')), 'empty file');
  assert.ok(!fs.existsSync(path.join(saveDir, '项目 资料', '.DS_Store')), 'junk skipped');
  assert.strictEqual(sha(path.join(saveDir, 'big.bin')), sha(big));
  assert.ok(fs.existsSync(path.join(saveDir, 'note.md')));
  console.log(`✓ folder + files arrive intact (${(64.6 / secs).toFixed(0)} MB/s on loopback)`);

  // second send of the same folder gets a new name, not an overwrite
  const k2 = await a.sendPaths([bId], [folder]);
  await waitFor(() => a.history.get(k2[0]).state === 'done', 10000, 'second folder');
  assert.ok(fs.existsSync(path.join(saveDir, '项目 资料 (1)', 'a.txt')), 'renamed folder');
  console.log('✓ name clashes become "name (1)"');

  // text both ways, auto clipboard on the receiver
  a.sendText([bId], '你好 https://example.com');
  await waitFor(() => b.history.list().find((x) => x.type === 'text' && x.dir === 'in'), 5000, 'text');
  assert.deepStrictEqual(b.clips.find((c) => c[0] === 'text'), ['text', '你好 https://example.com']);
  console.log('✓ text delivered and copied');

  // pasted files go to the clipboard on arrival
  const k3 = await a.sendPaths([bId], [small], { clip: true });
  await waitFor(() => a.history.get(k3[0]).state === 'done', 5000, 'clip send');
  await waitFor(() => b.clips.find((c) => c[0] === 'files'), 3000, 'clip files');
  console.log('✓ pasted files land in the receiver clipboard');

  // sender cancels mid-way: receiver ends cancelled and leaves no .lxpart behind
  const huge = path.join(src, 'huge.bin');
  fs.writeFileSync(huge, Buffer.alloc(400 * 1024 * 1024, 7));
  const k4 = await a.sendPaths([bId], [huge]);
  await waitFor(() => a.history.get(k4[0]).doneBytes > 5 * 1024 * 1024, 10000, 'huge started');
  a.cancel(k4[0]);
  const inKey = 'in:' + a.history.get(k4[0]).id;
  await waitFor(() => b.history.get(inKey) && b.history.get(inKey).state === 'cancelled', 5000, 'receiver cancelled');
  await sleep(300);
  assert.ok(!fs.readdirSync(saveDir).some((n) => n.endsWith('.lxpart')), 'no part files left');
  console.log('✓ cancel stops both sides and cleans up');

  // receiver cancels: sender sees "对方取消了"
  const k5 = await a.sendPaths([bId], [huge]);
  const inKey5 = 'in:' + a.history.get(k5[0]).id;
  await waitFor(() => b.history.get(inKey5) && b.history.get(inKey5).doneBytes > 5 * 1024 * 1024, 10000, 'huge 2 started');
  b.cancel(inKey5);
  await waitFor(() => a.history.get(k5[0]).state === 'cancelled', 8000, 'sender sees cancel');
  assert.strictEqual(a.history.get(k5[0]).note, '对方取消了');
  console.log('✓ receiver cancel reaches the sender');

  // resume: kill the connection mid-file, the sender picks up from where it stopped
  const k6 = await a.sendPaths([bId], [huge]);
  const rt6 = a.outRt.get(k6[0]);
  await waitFor(() => a.history.get(k6[0]).doneBytes > 50 * 1024 * 1024, 15000, 'huge 3 progress');
  for (const r of rt6.reqs) r.destroy(); // simulate a dropped connection
  await waitFor(() => a.history.get(k6[0]).state !== 'running', 60000, 'resumed send done');
  assert.strictEqual(a.history.get(k6[0]).state, 'done', a.history.get(k6[0]).message);
  const got = b.history.get('in:' + a.history.get(k6[0]).id).paths[0];
  assert.strictEqual(fs.statSync(got).size, 400 * 1024 * 1024);
  assert.strictEqual(sha(got), sha(huge));
  console.log('✓ dropped connection resumes and the file is intact');

  // Offline devices never get a pending send, even via group sends or explicit retries.
  const c = makeEngine('Gamma', 27810);
  await c.start();
  await a.addPeer('127.0.0.1:' + c.port);
  const cId = c.config.get('id');
  c.stop();
  await sleep(250);
  a.goneLan(cId);
  const before = a.history.list().length;
  await assert.rejects(a.sendPaths([cId], [small]), /离线/);
  assert.throws(() => a.sendText([cId], 'offline'), /离线/);
  assert.strictEqual(a.history.list().length, before);
  const mixed = [...await a.sendPaths([cId, bId], [small]), ...a.sendText([cId, bId], 'online only')];
  assert.strictEqual(mixed.length, 2);
  await waitFor(() => mixed.every(k => a.history.get(k).peerId === bId && a.history.get(k).state === 'done'));

  // Stale discovery should fail before posting a payload to a reused IP/port.
  const peer = a.peers.get(cId);
  const oldAddr = peer.addr;
  peer.addr = '127.0.0.1:' + b.port;
  peer.lanSeen = Date.now();
  const [staleText] = a.sendText([cId], 'must never arrive');
  await waitFor(() => a.history.get(staleText).state === 'error');
  assert(!b.history.list().some(it => it.text === 'must never arrive'));
  peer.addr = oldAddr;
  peer.lanSeen = Date.now();
  const [staleFile] = await a.sendPaths([cId], [small]);
  await waitFor(() => a.history.get(staleFile).state === 'error');
  await assert.rejects(a.retry(staleFile), /离线/);
  await assert.rejects(a.retry(staleText), /离线/);
  const c2 = makeEngine('Gamma', 27810);
  c2.config.data.id = cId;
  await c2.start();
  await a.addPeer('127.0.0.1:' + c2.port);
  await sleep(500);
  assert.strictEqual(c2.history.list().length, 0);
  assert.strictEqual(a.history.get(staleText).state, 'error');
  assert.strictEqual(a.history.get(staleFile).state, 'error');
  await a.retry(staleText);
  await waitFor(() => c2.history.list().length === 1);
  console.log('✓ offline sends refused, groups skip offline peers, only manual retry sends after reconnect');

  // history survives a restart
  a.history.saveNow();
  const { History: H } = require('../src/main/history');
  const again = new H(path.join(root, 'Alpha', 'data'));
  assert.ok(again.list().length >= 7);
  console.log('✓ history persists (' + again.list().length + ' items)');

  for (const e of [a, b, c2]) e.stop();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('\nAll transfer tests passed.');
  setTimeout(() => process.exit(0), 300);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
