'use strict';

const REPO = 'https://github.com/jasminethurder/XYZ-LanXfer';
const FEED = REPO + '/releases/latest/download/update.json';
const MAX_INSTALLER = 512 * 1024 * 1024;
const isVersion = v => typeof v === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v);

function installerName(platform, version) {
  if (!isVersion(version)) throw new Error('版本格式不正确');
  switch (platform) {
    case 'darwin-arm64': return 'XYZ-LanXfer-' + version + '-arm64.dmg';
    case 'darwin-x64': return 'XYZ-LanXfer-' + version + '-x64.dmg';
    case 'win32-x64': return 'XYZ-LanXfer-Setup-' + version + '.exe';
    default: throw new Error('此平台尚未提供安装包');
  }
}

function assetURL(platform, version) {
  return REPO + '/releases/download/v' + version + '/' + installerName(platform, version);
}

// Keep the upstream URL fixed. Only follow HTTPS redirects to GitHub asset hosts.
async function githubFetch(url, options) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, { ...options, redirect: 'manual' });
    if (res.status === 200) return res;
    await res.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(res.status) || !res.headers.has('location')) {
      throw new Error('GitHub 返回 HTTP ' + res.status);
    }
    const next = new URL(res.headers.get('location'), url);
    if (next.protocol !== 'https:' || next.port || next.username || next.password ||
        !(next.hostname === 'github.com' || next.hostname.endsWith('.githubusercontent.com'))) {
      throw new Error('更新地址不受信任');
    }
    url = next.href;
  }
  throw new Error('更新地址重定向过多');
}

async function readFeed(request) {
  const response = await request(FEED, { signal: AbortSignal.timeout(20000) });
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) throw new Error('更新清单过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

module.exports = { REPO, MAX_INSTALLER, installerName, isVersion, assetURL, githubFetch, readFeed };
