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

// Use a dedicated, memory-only Chromium session for the system proxy. Apply
// the same allowlist to the initial URL and every redirect before connecting.
function allowedURL(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
    (u.hostname === 'github.com' || u.hostname.endsWith('.githubusercontent.com'));
}

function githubClient(session) {
  const client = session.fromPartition('lanxfer-updates', { cache: false });
  client.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: !allowedURL(details.url) });
  });
  return async (url, options) => {
    if (!allowedURL(url)) throw new Error('更新地址不受信任');
    const res = await client.fetch(url, { ...options, credentials: 'omit', redirect: 'follow' });
    if (res.status === 200) return res;
    await res.body?.cancel();
    throw new Error('GitHub 返回 HTTP ' + res.status);
  };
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

module.exports = { REPO, MAX_INSTALLER, installerName, isVersion, assetURL, allowedURL, githubClient, readFeed };
