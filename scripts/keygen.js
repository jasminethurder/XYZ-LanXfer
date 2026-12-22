'use strict';
// Run only when establishing a new update channel. Never overwrite a key.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const file = process.env.LANXFER_SIGNING_KEY || path.join(os.homedir(), '.lanxfer', 'update-signing-key.pem');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
const pub = publicKey.export({ type: 'spki', format: 'pem' });
fs.writeFileSync(path.resolve(__dirname, '../src/main/update-key.js'),
  "'use strict';\n// Ed25519 public key for signed updates.\nmodule.exports = " + JSON.stringify(pub) + ';\n');
console.log('已生成更新签名密钥。请单独备份私钥，切勿提交。');
