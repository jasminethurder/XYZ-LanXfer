'use strict';
// Signs the installers in dist/ and puts them in this computer's LanXfer update cache.
// From then on, every device on the LAN with an older version sees "有新版本" and can update
// from this computer (and passes the update on after installing it).
//
//   npm run dist          # build dist/XYZ-LanXfer-<v>-arm64.dmg, -x64.dmg, XYZ-LanXfer-Setup-<v>.exe
//   npm run release:lan   # sign them and offer them on the LAN
//
// The signing key lives outside the project: ~/.lanxfer/update-signing-key.pem (back it up!).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { signedText, platformOfInstaller } = require('../src/main/updater');

const ROOT = path.join(__dirname, '..');
const version = require('../package.json').version;
const keyFile = process.env.LANXFER_SIGNING_KEY || path.join(os.homedir(), '.lanxfer', 'update-signing-key.pem');
const appData = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.platform === 'win32' ? process.env.APPDATA : path.join(os.homedir(), '.config');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const cacheDir = arg('--dir') || path.join(appData, 'LanXfer-desktop', 'updates');

if (!fs.existsSync(keyFile)) {
  console.error(`没有找到签名私钥 ${keyFile}。只有生成过这把钥匙的电脑才能发布更新。`);
  process.exit(1);
}
const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
const expected = require('../src/main/update-key');
const actual = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
if (actual.trim() !== expected.trim()) {
  console.error('签名私钥和 src/main/update-key.js 里的公钥对不上，签出来的更新没人会接受。');
  process.exit(1);
}

const dist = path.join(ROOT, 'dist');
const found = fs.readdirSync(dist).map((n) => ({ n, info: platformOfInstaller(n) })).filter((x) => x.info && x.info.version === version);
if (!found.length) {
  console.error(`dist/ 里没有 ${version} 的安装包，先运行 npm run dist`);
  process.exit(1);
}

fs.mkdirSync(cacheDir, { recursive: true });
const manifestFile = path.join(cacheDir, 'manifest.json');
let manifest = { packages: {} };
try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (_) {}
manifest.packages = manifest.packages || {};

for (const { n, info } of found) {
  const src = path.join(dist, n);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
  const sig = crypto.sign(null, Buffer.from(signedText(info.platform, info.version, sha256)), privateKey).toString('base64');
  const old = manifest.packages[info.platform];
  if (old && old.file && old.file !== n) fs.rmSync(path.join(cacheDir, path.basename(old.file)), { force: true });
  fs.copyFileSync(src, path.join(cacheDir, n));
  manifest.packages[info.platform] = { version: info.version, file: n, size: fs.statSync(src).size, sha256, sig, added: Date.now() };
  console.log(`✓ ${info.platform.padEnd(13)} ${info.version}  ${n}`);
}
const tmp = manifestFile + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(manifest, null, 1));
fs.renameSync(tmp, manifestFile);
console.log(`\n已放进 ${cacheDir}\n这台电脑上的 LanXfer 运行时，局域网里的旧版本几秒内就会看到更新提示。`);
