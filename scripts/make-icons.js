'use strict';
// Draws every icon LanXfer needs from SVG, using Electron's own renderer.
// Run with: npx electron scripts/make-icons.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'assets');
const BUILD = path.join(ROOT, 'build');

const ARROWS = (sw, color = '#fff') => `<g fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">
  <path d="M300 432 H724 L614 322"/><path d="M724 592 H300 L410 702"/></g>`;

const DEFS = `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#62a0ff"/><stop offset=".5" stop-color="#2f63f6"/><stop offset="1" stop-color="#5a3cf0"/>
  </linearGradient>
  <radialGradient id="glow" cx=".3" cy=".18" r=".9">
    <stop offset="0" stop-color="#fff" stop-opacity=".32"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/>
  </radialGradient>
  <filter id="outer" x="-10%" y="-10%" width="120%" height="125%">
    <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#0b1440" flood-opacity=".28"/>
  </filter>
  <filter id="glyph" x="-20%" y="-30%" width="140%" height="160%">
    <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#0a1560" flood-opacity=".35"/>
  </filter>
</defs>`;

// macOS: the rounded square sits inside the 1024 grid with room for its shadow.
const macIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${DEFS}
  <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#bg)" filter="url(#outer)"/>
  <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#glow)"/>
  <rect x="101" y="101" width="822" height="822" rx="185" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="2"/>
  <g filter="url(#glyph)">${ARROWS(68)}</g>
</svg>`;

// Windows / Linux: fill the canvas.
const flatIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${DEFS}
  <rect x="24" y="24" width="976" height="976" rx="220" fill="url(#bg)"/>
  <rect x="24" y="24" width="976" height="976" rx="220" fill="url(#glow)"/>
  <g filter="url(#glyph)" transform="translate(-56 -56) scale(1.11)">${ARROWS(78)}</g>
</svg>`;

const withDot = (svg, r = 130) => svg.replace('</svg>', `<circle cx="${1000 - r}" cy="${r + 24}" r="${r}" fill="#ff3b30" stroke="#fff" stroke-width="40"/></svg>`);

const trayTemplate = (dot) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24">
  <g fill="none" stroke="#000" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3.5 9.5h14l-3.6-3.6"/><path d="M${dot ? 17.5 : 20.5} 14.5h-14l3.6 3.6"/></g>
  ${dot ? '<circle cx="20" cy="15" r="3.4" fill="#000"/>' : ''}</svg>`;

const badge = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="13" fill="#e5484d" stroke="#fff" stroke-width="3"/></svg>`;

const dmgBg = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" width="${540 * scale}" height="${380 * scale}" viewBox="0 0 540 380">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7f9ff"/><stop offset="1" stop-color="#e9eefc"/></linearGradient></defs>
  <rect width="540" height="380" fill="url(#g)"/>
  <text x="270" y="64" text-anchor="middle" font-family="-apple-system, PingFang SC" font-size="19" font-weight="600" fill="#1c1c1f">安装 XYZ LanXfer</text>
  <text x="270" y="90" text-anchor="middle" font-family="-apple-system, PingFang SC" font-size="13" fill="#6c6c74">把左边的图标拖到右边的「应用程序」文件夹</text>
  <g fill="none" stroke="#2f63f6" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity=".75">
    <path d="M232 205 H306"/><path d="M290 189 L308 205 L290 221"/></g>
</svg>`;

function render(svg, w, h, file) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: w, height: h, show: false, frame: false, transparent: true, useContentSize: true,
      webPreferences: { offscreen: true },
    });
    win.webContents.setFrameRate(10);
    const page = `<html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${w}px;height:${h}px}</style></head><body>${svg}</body></html>`;
    const tmp = path.join(require('os').tmpdir(), `lanxfer-icon-${process.pid}-${Math.random().toString(36).slice(2)}.html`);
    fs.writeFileSync(tmp, page);
    win.loadFile(tmp).then(() => {
      fs.rmSync(tmp, { force: true });
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
          fs.writeFileSync(file, img.resize({ width: w, height: h, quality: 'best' }).toPNG());
          win.destroy();
          resolve();
        } catch (e) { reject(e); }
      }, 250);
    }, reject);
  });
}

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {}); // keep going between renders
app.whenReady().then(async () => {
  fs.mkdirSync(ASSETS, { recursive: true });
  fs.mkdirSync(BUILD, { recursive: true });
  const jobs = [
    [macIcon, 1024, 1024, path.join(BUILD, 'icon.png')],
    [flatIcon, 1024, 1024, path.join(BUILD, 'icon-win.png')],
    [flatIcon, 512, 512, path.join(ASSETS, 'icon.png')],
    [flatIcon, 64, 64, path.join(ASSETS, 'drag.png')],
    [flatIcon, 32, 32, path.join(ASSETS, 'tray.png')],
    [withDot(flatIcon), 32, 32, path.join(ASSETS, 'tray-unread.png')],
    [trayTemplate(false), 16, 16, path.join(ASSETS, 'trayTemplate.png')],
    [trayTemplate(false), 32, 32, path.join(ASSETS, 'trayTemplate@2x.png')],
    [trayTemplate(true), 16, 16, path.join(ASSETS, 'trayUnreadTemplate.png')],
    [trayTemplate(true), 32, 32, path.join(ASSETS, 'trayUnreadTemplate@2x.png')],
    [badge, 32, 32, path.join(ASSETS, 'badge.png')],
    [dmgBg(1), 540, 380, path.join(BUILD, 'background.png')],
    [dmgBg(2), 1080, 760, path.join(BUILD, 'background@2x.png')],
  ];
  // the macOS icon set, for iconutil
  const iconset = path.join(BUILD, 'icon.iconset');
  fs.mkdirSync(iconset, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) {
    jobs.push([macIcon, s, s, path.join(iconset, `icon_${s}x${s}.png`)]);
    jobs.push([macIcon, s * 2, s * 2, path.join(iconset, `icon_${s}x${s}@2x.png`)]);
  }
  for (const [svg, w, h, file] of jobs) {
    await render(svg, w, h, file);
    console.log('wrote', path.relative(ROOT, file));
  }
  if (process.platform === 'darwin') {
    try {
      execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(BUILD, 'icon.icns')]);
      console.log('wrote build/icon.icns');
      execFileSync('tiffutil', ['-cathidpicheck', path.join(BUILD, 'background.png'), path.join(BUILD, 'background@2x.png'), '-out', path.join(BUILD, 'background.tiff')]);
      console.log('wrote build/background.tiff');
    } catch (e) { console.error('icns/tiff:', e.message); }
  }
  fs.rmSync(iconset, { recursive: true, force: true });
  app.quit();
});
