'use strict';
// Render the actual app in a temporary, offline profile with synthetic data only.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const { Engine } = require('../src/main/engine');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xyz-lanxfer-demo-'));
app.setPath('appData', tmp);
app.setPath('downloads', tmp);
app.setVersion(require('../package.json').version);
process.env.LANXFER_PROFILE = 'preview';
process.argv.push('--hidden');
const MB = 1024 ** 2;
const peers = [
  ['MacBook Air', 'darwin', 'lan', '192.0.2.12'],
  ['设计工作站', 'win32', 'lan', '192.0.2.23'],
  ['Mac mini', 'darwin', 'relay'],
  ['客厅电脑', 'win32', null],
];
const now = Date.now();
const names = ['海岸旅行素材', '产品手册.pdf', '插画源文件.zip', '周末排练.m4a', '记得带上相机和三脚架', '分镜草稿.pdf'];
Engine.prototype.start = async function () {
  const config = this.config.data;
  Object.assign(config, { name: '我的 MacBook Pro', id: 'local-demo', welcomed: true, saveDir: '~/Downloads/LanXfer' });
  Object.assign(config.prefs, { theme: 'light', showTray: false, autoUpdate: false, notify: false });
  this.selfInfo = () => ({ ...config, version: this.version, os: 'darwin', arch: 'arm64', ips: ['192.0.2.8'] });
  this.peerList = () => peers.map(([name, os, route, ip], i) => ({
    id: 'peer' + i, name, realName: name, os, route, addr: ip && ip + ':17790', lastSeen: now - 7200000,
  }));
  names.forEach((name, i) => {
    const peer = this.peerList()[[1, 0, 2, 1, 0, 3][i]];
    const bytes = [2400, 8.4, 376, 28, 0, 2.3][i] * MB;
    const dir = ['out', 'in', 'out', 'in', 'in', 'out'][i];
    const id = 'aabbcc' + i;
    const key = dir + ':' + id;
    const time = now - [0, 3, 11, 19, 31, 75][i] * 60000;
    this.history.put({
      id, key, name, dir, bytes, time, peerName: peer.name, peerId: peer.id, kind: i ? 'file' : 'folder',
      type: bytes ? 'batch' : 'text', text: bytes ? undefined : name, paths: [], fileCount: i ? 1 : 84,
      state: i === 0 ? 'running' : i === 5 ? 'error' : 'done', speed: i === 0 ? 86 * MB : 0,
      doneBytes: i ? bytes : bytes * 0.64, doneFiles: i ? 1 : 53, route: peer.route,
    });
    if (i !== 1) config.lastRead[peer.id] = now;
  });
};
require('../src/main/main');
const wait = ms => new Promise(r => setTimeout(r, ms));
app.once('browser-window-created', (_, win) => {
  const wc = win.webContents;
  wc.on('console-message', (details) => { if (details.level === 'error') console.error(details.message); });
  const run = js => wc.executeJavaScript(js);
  const click = selector => run('document.querySelector(' + JSON.stringify(selector) + ').click()').then(() => wait(200));
  const shot = async file => {
    await wait(400);
    const image = await wc.capturePage();
    fs.writeFileSync(path.resolve(__dirname, '..', file), image.toPNG());
  };
  wc.once('did-finish-load', async () => {
    try {
      await wait(800);
      assert.equal(await run("document.querySelectorAll('.transfer').length"), 6);
      win.setContentSize(1120, 802);
      wc.setBackgroundThrottling(false);
      for (const theme of ['light', 'dark']) {
        await run("window.lx.invoke('settings:prefs', { theme: '" + theme + "' })");
        await wait(400);
        assert.equal(await run("matchMedia('(prefers-color-scheme: dark)').matches"), theme === "dark");
        await shot('docs/' + theme + '.png');
      }
      await click('.activity-top button:nth-child(2)');
      assert.equal(await run("document.querySelectorAll('.transfer').length"), 1);
      await click('.transfer-body');
      assert.equal(await run("document.querySelector('.head-name').textContent"), '设计工作站');
      await click('.hub-link');
      assert.equal(await run("document.querySelector('.receive-mode input').checked"), false);
      await click('.receive-mode');
      assert.equal(await run("document.querySelector('.receive-mode input').checked"), true);
      await click('.me');
      await click('.set-nav button:nth-child(2)');
      assert.equal(await run("document.querySelector('.set-page .switch input').checked"), true);
      await click('.set-page .switch input');
      assert.equal(await run("document.querySelector('.receive-mode input').checked"), false);
      await click('.set-nav button:last-child');
      assert.ok(await run("document.querySelector('.set-page').innerText.includes('检查更新')"));
      await click('.sheet-head button');
      assert.equal(await run("document.querySelector('.transfer.error .icon-btn').disabled"), true);
      await click('.dev.offline');
      assert.equal(await run("document.querySelector('.composer-input').disabled"), true);
      assert.equal(await run("document.querySelectorAll('.composer button:enabled').length"), 0);
      await click('.dev:not(.offline):not(.all)');
      assert.equal(await run("document.querySelector('.composer-input').disabled"), false);
      win.webContents.send('pending', ['/tmp/example.txt']);
      await wait(300);
      assert.equal(await run("document.querySelectorAll('.pick-dev').length"), 3);
      await click('.sheet-head button');
      await click('.hub-link');
      win.setContentSize(760, 520);
      await wait(400);
      assert.ok(await run("document.querySelector('.hub').scrollWidth <= document.querySelector('.hub').clientWidth"));
      console.log('✓ transfer list, filters, consent switch, offline composer, online picker, small window');
      app.quit();
    } catch (err) { console.error(err); app.exit(1); }
  });
});
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
setTimeout(() => app.exit(1), 25000).unref();
