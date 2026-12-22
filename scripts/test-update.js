'use strict';
process.env.LANXFER_UDP_PORT = '27792'; // stay off the real discovery port
// LAN update test with a throwaway signing key: offer, download, signature and hash checks, passing it on.
// Run with: node scripts/test-update.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { Config } = require('../src/main/config');
const { History } = require('../src/main/history');
const { Engine } = require('../src/main/engine');
const { Updater, signedText, platformOfInstaller } = require('../src/main/updater');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lanxfer-update-'));
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' });
const PLATFORM = 'darwin-arm64';

function make(name, port, version) {
  const dataDir = path.join(root, name);
  fs.mkdirSync(dataDir, { recursive: true });
  const config = new Config({ dataDir, downloads: path.join(dataDir, 'Downloads'), port });
  config.data.name = name;
  const e = new Engine({ config, history: new History(dataDir), version, clipboard: null });
  e.updater = new Updater({ engine: e, dir: path.join(dataDir, 'updates'), version, platform: PLATFORM, publicKey: pub });
  return e;
}

function seed(engine, version, bytes, { badSig = false } = {}) {
  const dir = engine.updater.dir;
  fs.mkdirSync(dir, { recursive: true });
  const file = `LanXfer-${version}-test.bin`;
  fs.writeFileSync(path.join(dir, file), bytes);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const sig = crypto.sign(null, Buffer.from(signedText(PLATFORM, version, badSig ? '0'.repeat(64) : sha256)), privateKey).toString('base64');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ packages: { [PLATFORM]: { version, file, size: bytes.length, sha256, sig } } }));
  engine.updater.cache = null;
}

(async () => {
  assert.deepStrictEqual(platformOfInstaller('LanXfer-1.1.0-arm64.dmg'), { platform: 'darwin-arm64', version: '1.1.0' });
  assert.deepStrictEqual(platformOfInstaller('LanXfer-1.1.0-x64.dmg'), { platform: 'darwin-x64', version: '1.1.0' });
  assert.deepStrictEqual(platformOfInstaller('LanXfer-Setup-1.1.0.exe'), { platform: 'win32-x64', version: '1.1.0' });
  assert.strictEqual(platformOfInstaller('LanXfer-1.1.0-portable.exe'), null);
  console.log('✓ installer names map to platforms');

  const seedDev = make('Seed', 47790, '1.2.0');
  const old = make('Old', 47800, '1.0.0');
  const third = make('Third', 47810, '1.0.0');
  const pkg = crypto.randomBytes(5 * 1024 * 1024);
  seed(seedDev, '1.2.0', pkg);
  assert.deepStrictEqual(seedDev.updater.offers(), [{ p: PLATFORM, v: '1.2.0' }]);
  for (const e of [seedDev, old, third]) await e.start();

  await old.addPeer('127.0.0.1:' + seedDev.port);
  const offer = old.updater.bestOffer();
  assert.ok(offer && offer.version === '1.2.0' && offer.peerName === 'Seed', 'old device sees the offer');
  console.log('✓ an older device sees the newer version on the LAN');

  const file = await old.updater.update(); // no install hook: download only
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), crypto.createHash('sha256').update(pkg).digest('hex'));
  assert.strictEqual(old.updater.status.state, 'ready');
  assert.deepStrictEqual(old.updater.offers(), [{ p: PLATFORM, v: '1.2.0' }]);
  console.log('✓ download is verified and the device now shares it');

  // the updated device passes it on
  seedDev.stop();
  await third.addPeer('127.0.0.1:' + old.port);
  const o2 = third.updater.bestOffer();
  assert.ok(o2 && o2.peerName === 'Old', 'third gets it from the device that just updated');
  await third.updater.update();
  console.log('✓ the update spreads from device to device');

  // a tampered signature is neither shared nor installed
  const evil = make('Evil', 47820, '9.0.0');
  seed(evil, '9.9.9', crypto.randomBytes(1000), { badSig: true });
  assert.deepStrictEqual(evil.updater.offers(), [], 'bad package is not offered');
  // even if a device claims to have it, the download is refused
  await evil.start();
  const victim = make('Victim', 47830, '1.0.0');
  await victim.start();
  await victim.addPeer('127.0.0.1:' + evil.port);
  victim.peers.get(evil.config.get('id')).updates = [{ p: PLATFORM, v: '9.9.9' }];
  evil.updater.manifest = () => ({ [PLATFORM]: { version: '9.9.9', file: 'x', size: 1000, sha256: '0'.repeat(64), sig: 'AAAA', path: __filename } });
  await assert.rejects(victim.updater.update(), /签名/);
  console.log('✓ a package with a bad signature is refused');

  for (const e of [old, third, evil, victim]) e.stop();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('\nAll update tests passed.');
  setTimeout(() => process.exit(0), 300);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
