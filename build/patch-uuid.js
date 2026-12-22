'use strict';
// electron-builder afterPack hook: give LanXfer's executables their own Mach-O UUIDs.
//
// macOS enforces "Local Network" privacy by executable UUID. Every app built on the same Electron
// release ships a byte-identical main executable, so macOS cannot tell LanXfer from any other Electron
// app (or from Electron itself): it checks the wrong app's permission, never asks the user, and every
// connection to the LAN fails with EHOSTUNREACH. A UUID of our own fixes that. It is derived from the
// bundle id and architecture, so it stays the same from one LanXfer version to the next.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LC_UUID = 0x1b;
const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

function uuidFor(seed) {
  const b = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4 layout
  b[8] = (b[8] & 0x3f) | 0x80;
  return Buffer.from(b);
}

function patchThin(buf, base, seed) {
  const magic = buf.readUInt32LE(base);
  if (magic !== 0xfeedfacf) throw new Error('not a 64-bit Mach-O');
  const cpu = buf.readUInt32LE(base + 4);
  const ncmds = buf.readUInt32LE(base + 16);
  let off = base + 32;
  for (let i = 0; i < ncmds; i++) {
    const cmd = buf.readUInt32LE(off);
    const size = buf.readUInt32LE(off + 4);
    if (cmd === LC_UUID) {
      uuidFor(`${seed}/${cpu}`).copy(buf, off + 8);
      return true;
    }
    off += size;
  }
  return false;
}

function patchFile(file, seed) {
  const buf = fs.readFileSync(file);
  let n = 0;
  if (buf.readUInt32BE(0) === 0xcafebabe) { // universal binary
    const count = buf.readUInt32BE(4);
    for (let i = 0; i < count; i++) {
      const offset = buf.readUInt32BE(8 + i * 20 + 8);
      if (patchThin(buf, offset, seed)) n++;
    }
  } else if (patchThin(buf, 0, seed)) n++;
  fs.writeFileSync(file, buf);
  return n;
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const name = context.packager.appInfo.productFilename;
  const id = context.packager.appInfo.id;
  const app = path.join(context.appOutDir, `${name}.app`);
  const arch = ARCH[context.arch] || String(context.arch);
  const targets = [[path.join(app, 'Contents', 'MacOS', name), `${id}/main/${arch}`]];
  const fw = path.join(app, 'Contents', 'Frameworks');
  for (const entry of fs.readdirSync(fw)) {
    const m = /^(.+ Helper(?: \(.+\))?)\.app$/.exec(entry);
    if (m) targets.push([path.join(fw, entry, 'Contents', 'MacOS', m[1]), `${id}/${m[1]}/${arch}`]);
  }
  for (const [file, seed] of targets) {
    if (!patchFile(file, seed)) throw new Error('no LC_UUID in ' + file);
  }
  console.log(`  • 给 ${targets.length} 个可执行文件换上 LanXfer 自己的 UUID（${arch}）`);
};
