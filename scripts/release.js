'use strict';
// Generate the GitHub release manifest locally. Keep the signing key off the CI runner.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { signedText, verify } = require('../src/main/updater');
const { installerName, MAX_INSTALLER } = require('../src/main/releases');
const { writeJsonAtomic } = require('../src/main/util');
const { version } = require('../package.json');
const key = crypto.createPrivateKey(fs.readFileSync(process.env.LANXFER_SIGNING_KEY ||
  path.join(os.homedir(), '.lanxfer', 'update-signing-key.pem')));
const dist = path.resolve(__dirname, '../dist');
const packages = {};
for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
  const file = installerName(platform, version);
  const bytes = fs.readFileSync(path.join(dist, file));
  if (!bytes.length || bytes.length > MAX_INSTALLER) throw new Error('安装包大小异常 ' + file);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const sig = crypto.sign(null, Buffer.from(signedText(platform, version, sha256)), key).toString('base64');
  if (!verify(require('../src/main/update-key'), platform, version, sha256, sig)) throw new Error('签名与应用内公钥不匹配');
  packages[platform] = { version, file, size: bytes.length, sha256, sig };
  console.log('✓', platform, file);
}
writeJsonAtomic(path.join(dist, 'update.json'), { packages });
