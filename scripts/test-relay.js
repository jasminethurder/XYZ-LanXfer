'use strict';
process.env.LANXFER_UDP_PORT = '27791'; // stay off the real discovery port
// Relay test without a real server: LANXFER_RELAY_LOCAL=1 runs the relay's shell scripts locally,
// so the "server" is just a temp folder. Run with: node scripts/test-relay.js
process.env.LANXFER_RELAY_LOCAL = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { Config } = require('../src/main/config');
const { History } = require('../src/main/history');
const { Engine } = require('../src/main/engine');
const { Relay } = require('../src/main/relay');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lanxfer-relay-'));
const server = path.join(root, 'server');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function make(name, port) {
  const dataDir = path.join(root, name, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const config = new Config({ dataDir, downloads: path.join(root, name, 'Downloads'), port });
  config.data.name = name;
  config.data.relay = { enabled: true, target: 'local', port: 22, dir: server, mode: 'relay' };
  const e = new Engine({ config, history: new History(dataDir), version: '1.0.0-test', clipboard: null });
  e.relay = new Relay(e);
  return e;
}

async function waitFor(fn, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error('timed out waiting for ' + what);
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

(async () => {
  const a = make('Mac', 37790);
  const b = make('Windows', 37800);
  await a.start();
  await b.start();
  const aId = a.config.get('id');
  const bId = b.config.get('id');
  await waitFor(() => a.relay.status.state === 'ok' && b.relay.status.state === 'ok', 8000, 'relay ok');
  await a.relay.sync();
  await b.relay.sync();
  await a.relay.sync();
  assert.ok(a.relay.reachable(bId) && b.relay.reachable(aId), 'see each other through relay');
  assert.ok(a.relay.fresh(bId), 'fresh via relay');
  console.log('✓ devices find each other through the relay');

  // folder via relay
  const src = path.join(root, 'src', '照片');
  fs.mkdirSync(path.join(src, '2026/11'), { recursive: true });
  fs.mkdirSync(path.join(src, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(src, '2026/11/x.jpg'), crypto.randomBytes(2 * 1024 * 1024));
  fs.writeFileSync(path.join(src, 'readme.txt'), '说明');
  const [key] = await a.sendPaths([bId], [src]);
  await waitFor(() => a.history.get(key).stage === 'onRelay', 15000, 'upload to relay');
  console.log('  sender note:', a.history.get(key).note);
  await b.relay.sync();
  const inKey = 'in:' + a.history.get(key).id;
  await waitFor(() => b.history.get(inKey) && b.history.get(inKey).state === 'done', 15000, 'download from relay');
  const got = b.history.get(inKey).paths[0];
  assert.strictEqual(sha(path.join(got, '2026/11/x.jpg')), sha(path.join(src, '2026/11/x.jpg')));
  assert.strictEqual(fs.readFileSync(path.join(got, 'readme.txt'), 'utf8'), '说明');
  assert.ok(fs.existsSync(path.join(got, 'empty')));
  await a.relay.sync();
  await waitFor(() => a.history.get(key).stage === 'delivered', 8000, 'ack');
  console.log('✓ folder goes through the relay intact, sender sees "' + a.history.get(key).note + '"');

  // text via relay
  b.sendText([aId], 'from windows 你好');
  await waitFor(() => b.history.list().find((x) => x.type === 'text' && x.dir === 'out' && x.stage === 'onRelay'), 8000, 'text up');
  await a.relay.sync();
  await waitFor(() => a.history.list().find((x) => x.type === 'text' && x.dir === 'in' && x.text === 'from windows 你好'), 8000, 'text down');
  console.log('✓ text goes through the relay');

  // withdraw before pickup
  b.relay.stop(); // b does not sync, so the file stays in the mailbox
  const f = path.join(root, 'src', 'w.bin');
  fs.writeFileSync(f, crypto.randomBytes(1000));
  const [k2] = await a.sendPaths([bId], [f]);
  await waitFor(() => a.history.get(k2).stage === 'onRelay', 8000, 'upload 2');
  await a.cancel(k2);
  await waitFor(() => a.history.get(k2).state === 'cancelled', 5000, 'withdrawn');
  assert.strictEqual(a.history.get(k2).note, '已撤回');
  assert.ok(!fs.existsSync(path.join(server, 'lanxfer2', 'box', bId, a.history.get(k2).id)));
  console.log('✓ withdraw removes it from the relay');

  // nothing left behind on the "server"
  const left = fs.readdirSync(path.join(server, 'lanxfer2', 'box', bId));
  assert.deepStrictEqual(left, []);
  console.log('✓ mailbox is clean afterwards');

  a.stop();
  b.stop();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('\nAll relay tests passed.');
  setTimeout(() => process.exit(0), 300);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
