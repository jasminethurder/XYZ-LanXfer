'use strict';
// Compare each installer with the manifest without needing signing privileges.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { verify } = require('../src/main/updater');
const { installerName, MAX_INSTALLER } = require('../src/main/releases');
const key = require('../src/main/update-key');
const { version } = require('../package.json');
const dir = path.resolve(__dirname, '../dist');
const { packages } = JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'));

for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
  const pkg = packages[platform];
  assert.equal(pkg.version, version);
  assert.equal(pkg.file, installerName(platform, version));
  assert.ok(pkg.size > 0 && pkg.size <= MAX_INSTALLER);
  assert.ok(verify(key, platform, version, pkg.sha256, pkg.sig));
  const bytes = fs.readFileSync(path.join(dir, pkg.file));
  assert.equal(bytes.length, pkg.size);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pkg.sha256);
  console.log('✓', pkg.file, pkg.sha256);
}
