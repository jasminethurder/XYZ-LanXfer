'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Config } = require('../src/main/config');
const { Engine } = require('../src/main/engine');
const { History } = require('../src/main/history');
const { createServer } = require('../src/main/server');
const { Updater, signedText } = require('../src/main/updater');
const { installerName, assetURL, REPO } = require('../src/main/releases');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanxfer-public-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('upgrades default to automatic receipt, keep pauses and remember the new switch', t => {
  const dataDir = temp(t);
  for (const receiveMode of ['ask', 'auto', 'paused']) {
    fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ prefs: { receiveMode, autoClip: true } }));
    const cfg = new Config({ dataDir });
    assert.equal(cfg.get('prefs').confirmReceive, false);
    assert.equal(cfg.get('prefs').lanPaused, receiveMode === 'paused');
    assert.equal(cfg.get('prefs').autoClip, true);
    cfg.data.prefs.confirmReceive = true;
    cfg.saveNow();
    assert.equal(new Config({ dataDir }).get('prefs').confirmReceive, true);
  }
});

test('opt-in confirmation protects disk and clipboard, pause stays independent', async t => {
  const dataDir = temp(t);
  const config = new Config({ dataDir, downloads: dataDir });
  const history = new History(dataDir);
  const engine = new Engine({ config, history, version: '1.2.0', clipboard: { writeText: () => assert.fail() } });
  assert.ok(config.get('name').endsWith(config.get('id').slice(-4).toUpperCase()));
  assert.equal(config.get('prefs').autoClip, false);
  assert.equal(config.get('prefs').privateNotifications, true);
  config.set('relay', { enabled: true, target: 'user@relay.example.com', dir: '/data' });
  assert.equal(engine.helloInfo().relay, undefined);
  const server = createServer(engine);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); config.save.flush(); history.save.flush(); });
  const addr = '127.0.0.1:' + server.address().port;
  const from = { name: 'Sender', id: 'cafebabe', port: 17790 };
  const text = { from, id: 'abcd1234', text: 'sample' };
  const file = { from, id: 'aa11', files: [{ rel: 'demo.txt', size: 8 }] };
  assert.equal(engine.helloInfo().ask, false);
  config.data.prefs.confirmReceive = true;
  assert.equal(engine.helloInfo().ask, true);
  let asked = 0;
  engine.confirmReceive = async ({ remote }) => { assert.equal(remote, '127.0.0.1'); ++asked; return false; };
  await assert.rejects(engine.call(addr, 'POST', '/v1/text', text), { status: 403 });
  await assert.rejects(engine.call(addr, 'POST', '/v1/batch', file), { status: 403 });
  assert.equal(asked, 2);
  assert.deepEqual(history.list(), []);
  assert.equal(fs.existsSync(config.get('saveDir')), false);
  config.data.prefs.lanPaused = true;
  await assert.rejects(engine.call(addr, 'POST', '/v1/text', text), { status: 403 });
  assert.equal(asked, 2);
  config.data.prefs.lanPaused = false;
  engine.confirmReceive = async () => true;
  await engine.call(addr, 'POST', '/v1/text', text);
  assert.equal(history.list()[0].text, 'sample');
  assert.equal(history.list()[0].copied, undefined);
  await engine.call(addr, 'POST', '/v1/batch', file);
  const res = await fetch('http://' + addr + '/v1/batch/aa11/file/0', { method: 'PUT', body: 'small' });
  assert.equal(res.status, 400);
  await engine.call(addr, 'POST', '/v1/batch/aa11/cancel', {});
  config.set('lastVersion', '1.2.0');
  config.saveNow();
  const again = new Config({ dataDir, downloads: dataDir });
  assert.equal(again.get('lastVersion'), '1.2.0');
  assert.equal(again.get('name'), config.get('name'));
});

for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
  test('signed GitHub update for ' + platform, async t => {
    const dir = temp(t);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const bytes = crypto.randomBytes(2048);
    const version = '1.3.1';
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const sig = crypto.sign(null, Buffer.from(signedText(platform, version, sha256)), privateKey).toString('base64');
    const pkg = { version, file: installerName(platform, version), sha256, sig, size: bytes.length };
    const feed = { packages: { [platform]: pkg } };
    let downloads = 0;
    let installs = 0;
    let body;
    const options = { dir, version: '1.2.0', platform, publicKey, engine: { peers: new Map() },
      request: async url => {
        if (url === REPO + '/releases/latest/download/update.json') return Response.json(feed);
        assert.equal(url, assetURL(platform, version));
        downloads++;
        return new Response(body);
      },
      install: async (target, file) => {
        assert.equal(target, platform);
        assert.deepEqual(fs.readFileSync(file), bytes);
        installs++;
      },
    };
    const u = new Updater(options);
    pkg.sig = 'invalid';
    await u.check();
    assert.ok(u.checkError);
    assert.equal(u.bestOffer(), null);
    pkg.sig = sig;
    pkg.file = 'unexpected.exe';
    await u.check();
    assert.equal(u.bestOffer(), null);
    assert.equal(downloads, 0);
    pkg.file = installerName(platform, version);
    await u.check();
    assert.equal(u.publicStatus().offer.from, 'GitHub');
    assert.equal(new Updater(options).bestOffer().version, version);
    assert.equal(new Updater({ ...options, version: '1.3.2' }).bestOffer(), null);
    body = bytes.subarray(0, 10);
    await assert.rejects(u.update(), /校验/);
    body = Buffer.alloc(bytes.length);
    await assert.rejects(u.update(), /校验/);
    body = Buffer.alloc(bytes.length + 10);
    await assert.rejects(u.update(), /超过/);
    assert.equal(installs, 0);
    assert.deepEqual(u.offers(), []);
    assert.ok(!fs.readdirSync(dir).some(n => n.endsWith('.part')));
    body = bytes;
    await Promise.all([u.update(), u.update()]);
    assert.equal(installs, 1);
    assert.equal(downloads, 4);
    assert.deepEqual(u.offers(), [{ p: platform, v: version }]);
  });
}

test('GitHub downloads only follow HTTPS redirects to permitted hosts', () => {
  const { allowedURL } = require('../src/main/releases');
  assert.equal(allowedURL(REPO), true);
  assert.equal(allowedURL('https://release-assets.githubusercontent.com/file'), true);
  for (const url of ['http://github.com/', 'https://github.com.example.org/', 'https://user@github.com/', 'https://github.com:444/']) {
    assert.equal(allowedURL(url), false);
  }
});
