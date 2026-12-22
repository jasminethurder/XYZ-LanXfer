'use strict';
// electron-builder afterSign hook: re-sign the Mac app with the stable "LanXfer Code Signing" certificate.
// Use a dedicated identity if available, otherwise retain the builder signature.
const { execFileSync } = require('child_process');
const path = require('path');

const NAME = 'LanXfer Code Signing';

function identityHash() {
  if (process.env.LANXFER_SIGN_ID) return process.env.LANXFER_SIGN_ID;
  try {
    const out = execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' });
    const m = out.split('\n').map((l) => /\b([0-9A-F]{40})\s+"([^"]+)"/.exec(l)).find((x) => x && x[2] === NAME);
    return m ? m[1] : null;
  } catch (_) {
    return null;
  }
}

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const id = identityHash();
  if (!id) {
    console.warn(`  • 没有找到「${NAME}」证书，保持 ad-hoc 签名（更新后 macOS 会要求重新允许本地网络）`);
    return;
  }
  execFileSync('codesign', ['--force', '--deep', '--sign', id, '--identifier', 'app.lanxfer.desktop', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  const dr = execFileSync('codesign', ['-d', '-r-', app], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`  • 用「${NAME}」签名：${dr.trim().split('\n').pop()}`);
};
