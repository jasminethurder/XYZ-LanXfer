import { Hub } from './hub.js';
import { h, render, Component } from './vendor/preact.js';
import { useState, useEffect, useRef, useMemo, useLayoutEffect } from './vendor/hooks.js';
import { html, I, FileIcon, fileType } from './icons.js';
import * as F from './fmt.js';

const lx = window.lx;
const IS_MAC = lx.platform === 'darwin';
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const REVEAL = IS_MAC ? '在访达中显示' : '在文件夹中显示';
document.body.classList.add('platform-' + lx.platform);

async function call(ch, ...args) {
  const r = await lx.invoke(ch, ...args);
  if (!r || !r.ok) throw new Error((r && r.error) || '出错了');
  return r.value;
}

// ============ store ============
const store = {
  ready: false, self: null, prefs: {}, peers: [], relay: null, lastRead: {}, lastTarget: null,
  items: new Map(),
  selected: null,
  search: null, sheet: null, toasts: [], lightbox: null, dragging: false, flash: null, limit: 200,
};
const subs = new Set();
let raf = 0;
function set(patch) {
  Object.assign(store, typeof patch === 'function' ? patch(store) : patch);
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; for (const f of subs) f(); });
}
function useStore() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((v) => v + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return store;
}

const pickMeta = (m) => ({ self: m.self, prefs: m.prefs, peers: m.peers, relay: m.relay, lastRead: { ...m.lastRead, ...localRead }, lastTarget: m.lastTarget, update: m.update, lanBlocked: m.lanBlocked });
const localRead = {};

// ============ toasts ============
let toastId = 0;
function toast(text, action) {
  const id = ++toastId;
  set({ toasts: [...store.toasts.slice(-3), { id, text, action }] });
  setTimeout(() => set({ toasts: store.toasts.filter((t) => t.id !== id) }), action ? 7000 : 4200);
}
const fail = (e) => toast(e && e.message ? e.message : String(e));

// ============ helpers ============
const peerById = (id) => store.peers.find((p) => p.id === id);
const onlinePeers = () => store.peers.filter((p) => p.route);
function targetsOf(view) {
  if (view === 'all') return onlinePeers();
  const p = peerById(view);
  return p?.route ? [p] : [];
}
const osIcon = (os) => (os === 'darwin' ? I.laptop : os === 'linux' ? I.linux : I.desktop);

function peerSub(p) {
  if (p.route === 'lan') return `${F.osLabel(p.os)} · ${p.addr.replace(/:\d+$/, '')}`;
  if (p.route === 'relay') return `${F.osLabel(p.os)} · 经中转服务器在线`;
  return `离线 · ${F.ago(p.lastSeen)}`;
}

function unreadOf(id) {
  const since = store.lastRead[id] || 0;
  let n = 0;
  for (const it of store.items.values()) {
    if (it.peerId === id && it.dir === 'in' && it.state !== 'running' && it.time > since) n++;
  }
  return n;
}

function busyWith(id) {
  for (const it of store.items.values()) if (it.peerId === id && it.state === 'running') return true;
  return false;
}

function sidebarOrder() {
  const on = onlinePeers();
  const off = store.peers.filter((p) => !p.route);
  return [...(on.length >= 2 ? ['all'] : []), ...on.map((p) => p.id), ...off.map((p) => p.id)];
}

let stickToBottom = true;
function select(id) {
  stickToBottom = true;
  set({ selected: id, search: null, limit: 200 });
  reportView();
}

function reportView() {
  const id = store.selected;
  if (document.hasFocus() && id) {
    const now = Date.now();
    if (id === 'all') for (const p of store.peers) localRead[p.id] = now;
    else localRead[id] = now;
    set({ lastRead: { ...store.lastRead, ...localRead } });
  }
  call('view', { peerId: id }).catch(() => {});
}

async function sendPaths(peerIds, paths, clip = false) {
  if (!peerIds.length || !paths.length) return;
  try {
    stickToBottom = true;
    await call('send:paths', { peerIds, paths, clip });
  } catch (e) { fail(e); }
}

async function pick(mode) {
  const t = targetsOf(store.selected);
  if (!t.length && store.selected) return toast('对方已离线，未发送。请上线后再试。');
  if (!onlinePeers().length) return toast('当前没有在线设备');
  if (!t.length) {
    const paths = await call('pick', { mode }).catch(fail);
    if (paths && paths.length) openPicker({ paths });
    return;
  }
  stickToBottom = true;
  await call('pick', { peerIds: t.map((p) => p.id), mode }).catch(fail);
}

const composerApi = { insert: null, focus: null };

async function pasteSend(allowText) {
  const t = targetsOf(store.selected);
  if (!t.length && store.selected) return toast('对方已离线，未发送。请上线后再试。');
  if (!onlinePeers().length) return toast('当前没有在线设备');
  if (!t.length) {
    const got = await call('clipboard:read').catch(fail);
    if (!got) return;
    if (got.kind === 'empty') return toast('剪贴板里没有可以发送的内容');
    return openPicker(got.kind === 'text' ? { text: got.text } : { paths: got.paths, clip: true });
  }
  try {
    stickToBottom = true;
    const r = await call('send:clipboard', { peerIds: t.map((p) => p.id), allowText });
    if (r.kind === 'empty') toast('剪贴板是空的：先复制文件、截图或文字');
    else if (r.kind === 'text' && !allowText && composerApi.insert) composerApi.insert(r.text);
  } catch (e) { fail(e); }
}

function openPicker(sheet) { set({ sheet: { type: 'pick', ...sheet } }); }
function openSettings(tab) { set({ sheet: { type: 'settings', tab } }); }
const closeSheet = () => set({ sheet: null });

async function confirmBox(message, detail, ok, danger) {
  return call('confirm', { message, detail, ok, danger }).catch(() => false);
}

async function nativeMenu(items) {
  return call('menu', items).catch(() => null);
}

// ============ boot & events ============
async function boot() {
  const st = await call('state');
  const items = new Map(st.items.map((i) => [i.key, i]));
  set({ ready: true, ...pickMeta(st), items });
  select(null);
  if (!st.welcomed && st.self.migratedFrom) set({ sheet: { type: 'welcome', migrated: true } });
}

lx.on('items', (list) => {
  const m = new Map(store.items);
  let arrived = false;
  for (const it of list) {
    const old = m.get(it.key);
    m.set(it.key, it);
    if (it.dir === 'in' && it.state !== 'running' && (!old || old.state === 'running')) arrived = true;
    if (!old && it.dir === 'out') stickToBottom = true;
  }
  set({ items: m });
  if (arrived) reportView();
});
lx.on('removed', (keys) => {
  const m = new Map(store.items);
  for (const k of keys) m.delete(k);
  set({ items: m });
});
lx.on('meta', (m) => {
  set(pickMeta(m));
  if (store.selected && (store.selected === 'all' ? onlinePeers().length < 2 : !peerById(store.selected))) select(null);
});
lx.on('navigate', ({ peerId, key }) => {
  if (peerId && store.selected !== 'all' && store.selected !== peerId) select(peerId);
  set({ flash: key, search: null });
  setTimeout(() => { if (store.flash === key) set({ flash: null }); }, 1800);
});
lx.on('pending', (paths) => {
  if (store.sheet && store.sheet.type === 'pick') set({ sheet: { ...store.sheet, paths: [...(store.sheet.paths || []), ...paths] } });
  else openPicker({ paths });
});
lx.on('open-settings', (tab) => openSettings(tab));
lx.on('update', (u) => set({ update: u }));
lx.on('toast', (t) => toast(t));
lx.on('home', () => { closeSheet(); select(null); });
lx.on('pick-files', () => pick('files'));
lx.on('paste-send', () => pasteSend(true));
lx.on('add-device', () => set({ sheet: { type: 'add' } }));
lx.on('focus-search', () => set({ search: store.search ?? '' }));
lx.on('focus', () => reportView());
window.addEventListener('focus', () => reportView());

// ---------- drag and drop ----------
let dragDepth = 0;
let selfDrag = false;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || selfDrag) return;
  e.preventDefault();
  if (++dragDepth === 1 && !store.sheet) set({ dragging: true });
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e) || selfDrag) return;
  if (--dragDepth <= 0) { dragDepth = 0; set({ dragging: false }); }
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = selfDrag ? 'none' : 'copy';
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  set({ dragging: false });
  if (selfDrag) { selfDrag = false; return; }
  const paths = [...e.dataTransfer.files].map((f) => lx.pathFor(f)).filter(Boolean);
  if (!paths.length) return;
  if (store.sheet && store.sheet.type === 'pick') {
    set({ sheet: { ...store.sheet, paths: [...(store.sheet.paths || []), ...paths] } });
    return;
  }
  if (store.sheet) return;
  const t = targetsOf(store.selected);
  if (!t.length && store.selected) return toast('对方已离线，未发送。请上线后再试。');
  if (!onlinePeers().length) return toast('当前没有在线设备');
  if (!t.length) openPicker({ paths });
  else sendPaths(t.map((p) => p.id), paths);
});
window.addEventListener('mousemove', (e) => { if (selfDrag && e.buttons === 0) selfDrag = false; });

// ---------- paste anywhere ----------
document.addEventListener('paste', (e) => {
  if (!store.ready || store.sheet) return;
  const field = e.target.closest && e.target.closest('input, textarea');
  if (field && !field.classList.contains('composer-input')) return;
  const dt = e.clipboardData;
  const files = dt && ([...(dt.types || [])].includes('Files') || dt.files.length > 0);
  if (field && !files) return; // plain text into the message box
  e.preventDefault();
  pasteSend(false);
});

// ---------- keyboard ----------
window.addEventListener('keydown', (e) => {
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  if (e.key === 'Escape') {
    if (store.lightbox) return set({ lightbox: null });
    if (store.sheet) return closeSheet();
    if (store.search !== null) return set({ search: null });
  }
  if (store.lightbox) {
    if (e.key === 'ArrowLeft') return stepLightbox(-1);
    if (e.key === 'ArrowRight') return stepLightbox(1);
  }
  if (mod && e.key === '0' && !store.sheet) { e.preventDefault(); select(null); return; }
  if (mod && !e.shiftKey && /^[1-9]$/.test(e.key)) {
    const id = sidebarOrder()[Number(e.key) - 1];
    if (id) { e.preventDefault(); select(id); }
    return;
  }
  if (!IS_MAC && mod) {
    const k = e.key.toLowerCase();
    if (k === 'f') { e.preventDefault(); set({ search: store.search ?? '' }); }
    else if (k === ',') { e.preventDefault(); openSettings(); }
    else if (k === 'o') { e.preventDefault(); pick('files'); }
    else if (k === 'n') { e.preventDefault(); set({ sheet: { type: 'add' } }); }
    else if (k === 'v' && e.shiftKey) { e.preventDefault(); pasteSend(true); }
  }
});

// ============ components ============
function memo(Fn) {
  return class Memo extends Component {
    shouldComponentUpdate(next) {
      for (const k in next) if (next[k] !== this.props[k]) return true;
      for (const k in this.props) if (!(k in next)) return true;
      return false;
    }
    render(props) { return h(Fn, props); }
  };
}

function Avatar({ p, cls = '', dot }) {
  if (p === 'all') return html`<span class=${'avatar gray ' + cls}>${I.devices()}</span>`;
  const d = dot === undefined ? null : dot;
  return html`<span class=${'avatar ' + cls} style=${{ '--h': F.hue(p.id) }}>
    ${osIcon(p.os)()}
    ${d ? html`<i class=${'dot ' + (d === 'lan' ? '' : d)}></i>` : null}
  </span>`;
}
const dotOf = (p) => (p.route === 'lan' ? 'lan' : p.route === 'relay' ? 'relay' : 'off');

// ---------- sidebar ----------
function Sidebar({ s }) {
  const online = s.peers.filter((p) => p.route);
  const offline = s.peers.filter((p) => !p.route);
  const self = s.self;
  const r = s.relay;
  const relayOn = r.config.enabled && r.config.target && r.config.mode !== 'lan';
  let netCls = self.ips.length ? 'ok' : '';
  let netText = self.ips[0] || '没有连接网络';
  if (relayOn) {
    const st = r.status.state;
    if (st === 'ok') netText += ' · 中转已连接';
    else if (st === 'unreachable') { netText += ' · 中转连不上'; netCls = 'warn'; }
    else if (st === 'auth') { netText = '中转需要设置一次'; netCls = 'err'; }
    else if (st === 'error') { netText = '中转出错了'; netCls = 'err'; }
    else netText += ' · 中转连接中…';
  }
  return html`<aside class="sidebar">
    <div class="side-top drag">
      <div class="brand"><img src="assets/icon.png" alt="" />XYZ LanXfer</div>
    </div>
    <div class="side-body scroll">
      <button class=${'hub-link' + (!s.selected ? ' sel' : '')} onClick=${() => select(null)}>
        ${I.grid()}<span class="grow">传输中心</span><small>${MOD}0</small>
      </button>
      <div class="side-label">
        <span class="grow">设备${online.length ? ` · ${online.length} 台在线` : ''}</span>
        <button class="icon-btn" title="手动添加设备" onClick=${() => set({ sheet: { type: 'add' } })}>${I.plus()}</button>
      </div>
      ${online.length >= 2 ? html`
        <button class=${'dev' + (s.selected === 'all' ? ' sel' : '')} onClick=${() => select('all')}>
          <${Avatar} p="all" />
          <span class="dev-text"><span class="dev-name"><span>全部设备</span></span>
            <span class="dev-sub">同时发给 ${online.length} 台</span></span>
        </button>` : null}
      ${online.map((p) => html`<${DevRow} key=${p.id} p=${p} sel=${s.selected === p.id} unread=${unreadOf(p.id)} busy=${busyWith(p.id)} />`)}
      ${!online.length ? html`<div class="side-empty">
          <div class="radar">${I.wifi()}</div>
          正在寻找附近的设备…<br />在同一网络的另一台电脑上打开 XYZ LanXfer
        </div>` : null}
      ${offline.length ? html`<div class="side-label"><span>离线</span></div>
        ${offline.map((p) => html`<${DevRow} key=${p.id} p=${p} sel=${s.selected === p.id} unread=${unreadOf(p.id)} busy=${busyWith(p.id)} offline />`)}` : null}
    </div>
    ${s.lanBlocked ? html`<div class="update-card warn">
        <div class="update-head"><span class="update-icon">${I.wifi()}</span>
          <div class="grow"><div class="update-title">macOS 拦住了本地网络</div>
            <div class="update-sub">所以连不上其他设备。在「隐私与安全性 › 本地网络」里打开 XYZ LanXfer（有几个就都打开），然后重新打开 XYZ LanXfer。</div></div></div>
        <button class="btn sm primary" onClick=${() => call('open:localNetwork')}>打开设置</button>
      </div>` : null}
    <${UpdateNotice} u=${s.update} />
    ${s.prefs.lanPaused ? html`<button class="receive-mode paused" onClick=${() => openSettings('receive')}>
      ${I.inbox()}<span class="grow">局域网接收已暂停</span>${I.right()}
    </button>` : html`<label class="receive-mode" title="关闭时自动接收文件和文字，请仅在可信网络使用">
      ${I.inbox()}<span class="grow">接收前确认</span>
      <span class="switch"><input type="checkbox" role="switch" checked=${s.prefs.confirmReceive}
        onChange=${e => savePrefs({ confirmReceive: e.currentTarget.checked })} /><i></i></span>
    </label>`}
    <div class="side-foot">
      <button class="me" title="本机设置" onClick=${() => openSettings('general')}>
        <${Avatar} p=${self} />
        <span class="grow" style="min-width:0">
          <div class="me-name">${self.name}</div>
          <div class="me-sub"><i class=${'status-dot ' + netCls}></i><span>${netText}</span></div>
        </span>
      </button>
      <button class="icon-btn" title=${`设置（${MOD},）`} onClick=${() => openSettings()}>${I.gear()}</button>
    </div>
  </aside>`;
}

async function installUpdate() {
  try { await call('update:install'); } catch (e) { fail(e); }
}

function UpdateNotice({ u }) {
  if (!u) return null;
  const busy = u.state === 'downloading' || u.state === 'installing';
  if (!u.offer && !busy && u.state !== 'error') return null;
  const version = busy ? u.version : u.offer ? u.offer.version : u.version;
  let title = `XYZ LanXfer ${version} 可以更新了`;
  let sub = u.offer ? `${u.offer.from} 上有新版本，点一下更新，会自动重启` : '';
  if (u.state === 'downloading') { title = `正在下载 ${version}…`; sub = `从 ${u.from} 下载 · ${Math.floor((u.progress || 0) * 100)}%`; }
  if (u.state === 'installing') { title = '正在安装…'; sub = 'XYZ LanXfer 马上会自动重新打开'; }
  if (u.state === 'error') { title = '更新没有成功'; sub = u.message; }
  return html`<div class="update-card">
    <div class="update-head"><span class="update-icon">${busy ? I.spinner({ class: 'spin' }) : I.download()}</span>
      <div class="grow"><div class="update-title">${title}</div><div class="update-sub">${sub}</div></div></div>
    ${u.state === 'downloading' ? html`<div class="track"><i style=${{ width: Math.floor((u.progress || 0) * 100) + '%' }}></i></div>` : null}
    ${!busy && !u.checking && u.offer ? html`<button class="btn sm primary" onClick=${installUpdate}>${u.state === 'error' ? '再试一次' : '更新'}</button>` : null}
  </div>`;
}

const DevRow = memo(({ p, sel, unread, busy, offline }) => {
  const menu = async (e) => {
    e.preventDefault();
    const id = await nativeMenu([
      ...(offline ? [] : [{ id: 'send', label: '发送文件…' }]),
      { id: 'rename', label: '重命名…' },
      { type: 'separator' },
      { id: 'clear', label: '清空聊天记录' },
      { id: 'forget', label: '移除这台设备' },
    ]);
    if (id === 'send') { select(p.id); pick('files'); }
    if (id === 'rename') set({ sheet: { type: 'rename', peer: p } });
    if (id === 'clear') clearHistory(p);
    if (id === 'forget') forgetPeer(p);
  };
  return html`<button class=${'dev' + (sel ? ' sel' : '') + (offline ? ' offline' : '')} title=${p.realName !== p.name ? `${p.name}（${p.realName}）` : p.name}
    onClick=${() => select(p.id)} onContextMenu=${menu}>
    <${Avatar} p=${p} dot=${dotOf(p)} />
    <span class="dev-text">
      <span class="dev-name"><span>${p.name}</span></span>
      <span class=${'dev-sub' + (p.route === 'relay' ? ' relay' : '')}>${peerSub(p)}</span>
    </span>
    ${busy && !unread ? html`<span class="dev-busy">${I.spinner({ class: 'spin' })}</span>` : null}
    ${unread ? html`<span class="unread">${unread > 99 ? '99+' : unread}</span>` : null}
  </button>`;
});

async function clearHistory(p) {
  const ok = await confirmBox(p ? `清空和「${p.name}」的聊天记录？` : '清空全部聊天记录？', '只删除记录，收到的文件不会被删除。', '清空', true);
  if (ok) call('history:clear', p ? p.id : null).catch(fail);
}

async function forgetPeer(p) {
  const ok = await confirmBox(`移除「${p.name}」？`, '会同时清空和它的聊天记录。它下次出现在网络上时会重新显示。', '移除', true);
  if (!ok) return;
  await call('peer:forget', p.id).catch(fail);
  if (store.selected === p.id) select(null);
}

// ---------- header ----------
function Header({ s, view, peer, list }) {
  let up = 0;
  let down = 0;
  for (const it of s.items.values()) {
    if (it.state !== 'running' || !it.speed) continue;
    if (view !== 'all' && it.peerId !== view) continue;
    if (it.dir === 'out') up += it.speed; else down += it.speed;
  }
  const online = onlinePeers();
  let who;
  if (view === 'all') {
    who = html`<${Avatar} p="all" cls="lg" /><div style="min-width:0">
      <div class="head-name">全部设备</div>
      <div class="head-sub">${online.length ? `同时发给 ${online.length} 台：${online.map((p) => p.name).join('、')}` : '现在没有在线的设备'}</div></div>`;
  } else if (peer) {
    const dot = dotOf(peer);
    who = html`<${Avatar} p=${peer} cls="lg" dot=${dot} /><div style="min-width:0">
      <div class="head-name">${peer.name}</div>
      <div class="head-sub"><i class=${'status-dot ' + (dot === 'lan' ? 'ok' : '')} style=${dot === 'relay' ? 'background:var(--violet)' : ''}></i>
        ${peer.route === 'lan' ? `局域网直连 · ${peer.addr.replace(/:\d+$/, '')} · ${F.osLabel(peer.os)}`
          : peer.route === 'relay' ? `经中转服务器 · ${F.osLabel(peer.os)}`
          : `离线 · 上次在线 ${F.ago(peer.lastSeen)}`}</div></div>`;
  } else {
    who = html`<div><div class="head-name home-title">传输中心</div></div>`;
  }
  const more = async () => {
    const items = [{ id: 'update', label: '检查更新…' }];
    if (peer) items.push({ id: 'rename', label: '重命名设备…' });
    items.push({ id: 'folder', label: '打开接收文件夹' });
    items.push({ type: 'separator' });
    if (peer) items.push({ id: 'clear', label: '清空和它的聊天记录' });
    if (!view || view === 'all') items.push({ id: 'clearAll', label: '清空全部聊天记录' });
    if (peer) items.push({ id: 'forget', label: '移除这台设备' });
    const id = await nativeMenu(items);
    if (id === 'rename') set({ sheet: { type: 'rename', peer } });
    if (id === 'update') { openSettings('about'); call('update:check').catch(fail); }
    if (id === 'folder') call('folder:open');
    if (id === 'clear') clearHistory(peer);
    if (id === 'clearAll') clearHistory(null);
    if (id === 'forget') forgetPeer(peer);
  };
  return html`<header class="head drag">
    <div class="head-who grow">${who}</div>
    <div class="head-tools">
      ${up || down ? html`<div class="rate">${up ? html`<span class="up">↑ ${F.fmtSize(up)}/s</span>` : null}${down ? html`<span class="down">↓ ${F.fmtSize(down)}/s</span>` : null}</div>` : null}
      ${s.search !== null
        ? html`<${SearchBox} value=${s.search} />`
        : html`<button class="icon-btn" title=${`搜索记录（${MOD}F）`} onClick=${() => set({ search: '' })}>${I.search()}</button>`}
      <button class="icon-btn" title=${'打开接收文件夹：' + s.self.saveDir} onClick=${() => call('folder:open')}>${I.folderOpen()}</button>
      <button class="icon-btn" title="更多" onClick=${more}>${I.more()}</button>
    </div>
  </header>`;
}

function SearchBox({ value }) {
  const ref = useRef();
  useEffect(() => { ref.current && ref.current.focus(); }, []);
  return html`<div class="search">${I.search()}
    <input ref=${ref} placeholder="搜索文件名或文字" value=${value} onInput=${(e) => set({ search: e.currentTarget.value })}
      onKeyDown=${(e) => { if (e.key === 'Escape') { e.stopPropagation(); set({ search: null }); } }} />
    <button class="icon-btn" style="width:20px;height:20px" onClick=${() => set({ search: null })}>${I.x()}</button>
  </div>`;
}

// ---------- thread ----------
function buildList(items, view, search) {
  const q = (search || '').trim().toLowerCase();
  const out = [];
  for (const it of items.values()) {
    if (view !== 'all' && it.peerId !== view) continue;
    if (q) {
      const hay = (it.type === 'text' ? it.text : it.name + ' ' + (it.origName || '')) + ' ' + (it.peerName || '');
      if (!hay.toLowerCase().includes(q)) continue;
    }
    out.push(it);
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function Thread({ s, view, peer, list }) {
  const scroller = useRef();
  const inner = useRef();
  const near = useRef(true);
  const shown = list.length > s.limit ? list.slice(-s.limit) : list;
  const lastKey = shown.length ? shown[shown.length - 1].key : '';

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stickToBottom || near.current) { el.scrollTop = el.scrollHeight; stickToBottom = false; near.current = true; }
  }, [lastKey, view, shown.length]);

  useEffect(() => {
    const el = scroller.current;
    const box = inner.current;
    if (!el || !box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { if (near.current) el.scrollTop = el.scrollHeight; });
    ro.observe(box);
    return () => ro.disconnect();
  }, [view, !!shown.length]);

  useEffect(() => {
    if (!s.flash || !scroller.current) return;
    const node = scroller.current.querySelector(`[data-key="${CSS.escape(s.flash)}"]`);
    if (node) { near.current = false; node.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }, [s.flash, shown.length]);

  const onScroll = (e) => {
    const el = e.currentTarget;
    near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (!list.length) {
    return html`<div class="thread scroll">${s.search ? html`<div class="empty"><div class="hero soft">${I.search()}</div>
      <h2>没有找到「${s.search}」</h2><p>换个关键词试试</p></div>` : html`<${EmptyThread} view=${view} peer=${peer} />`}</div>`;
  }
  const showPeer = view === 'all';
  const rows = [];
  let day = '';
  if (list.length > shown.length) {
    rows.push(html`<button class="btn sm more-history" key="more" onClick=${() => set({ limit: s.limit + 300 })}>显示更早的 ${Math.min(300, list.length - shown.length)} 条记录</button>`);
  }
  for (const it of shown) {
    const d = new Date(it.time).toDateString();
    if (d !== day) { day = d; rows.push(html`<div class="day" key=${'d' + d}>${F.dayLabel(it.time)}</div>`); }
    const online = !!peerById(it.peerId)?.route;
    rows.push(it.type === 'text'
      ? html`<${TextRow} key=${it.key} it=${it} online=${online} showPeer=${showPeer} flash=${s.flash === it.key} />`
      : html`<${FileRow} key=${it.key} it=${it} online=${online} showPeer=${showPeer} flash=${s.flash === it.key} />`);
  }
  return html`<div class="thread scroll" ref=${scroller} onScroll=${onScroll}>
    <div class="thread-inner" ref=${inner}>${rows}</div>
  </div>`;
}

const hubActions = {
  pick, statusOf,
  clipboard: () => pasteSend(true),
  add: () => set({ sheet: { type: 'add' } }),
  more: () => set({ limit: store.limit + 200 }),
  jump: it => {
    select(it.peerId);
    set({ flash: it.key, limit: Math.max(200, store.items.size) });
    setTimeout(() => { if (store.flash === it.key) set({ flash: null }); }, 1800);
  },
  perform: async (action, it) => {
    try {
      if (action === 'copy') { await call('copyText', it.text); toast('已复制文字'); }
      else await call('item:' + action, it.key);
    } catch (e) { fail(e); }
  },
};

function EmptyThread({ view, peer }) {
  const name = view === 'all' ? '所有在线设备' : peer ? peer.name : '对方';
  if (peer && !peer.route) return html`<div class="empty">
    <div class="hero">${I.wifi()}</div>
    <h2>${name} 已离线</h2><p>请等对方上线后再发送。</p>
  </div>`;
  return html`<div class="empty">
    <div class="hero">${I.upload()}</div>
    <h2>把文件拖到这里，发给 ${name}</h2>
    <p>文件、文件夹都可以。复制了文件或截图？按 <kbd>${MOD}V</kbd> 直接发送。<br />文字在下面输入，按 Enter 发送。</p>
    <div class="acts">
      <button class="btn" onClick=${() => pick('files')}>${I.clip()}选择文件</button>
      ${!IS_MAC ? html`<button class="btn" onClick=${() => pick('folder')}>${I.folder()}选择文件夹</button>` : null}
    </div>
  </div>`;
}

// ---------- rows ----------
function metaLine(it, showPeer, extra = []) {
  const parts = [];
  if (showPeer) parts.push(it.dir === 'in' ? `来自 ${it.peerName}` : `发给 ${it.peerName}`);
  parts.push(F.hhmm(it.time));
  return html`<div class="meta" title=${F.fullTime(it.time)}>
    <span>${parts.join(' · ')}</span>
    ${it.route === 'relay' ? html`<span class="tag">经中转</span>` : null}
    ${it.clip ? html`<span class="tag clip">粘贴</span>` : null}
    ${extra}
  </div>`;
}

const TextRow = memo(({ it, online, showPeer, flash }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await call('copyText', it.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  const menu = async (e) => {
    const sel = String(window.getSelection() || '');
    if (sel) return; // let the normal copy menu work on a selection
    e.preventDefault();
    const items = [{ id: 'copy', label: '复制文字' }, { id: 'forward', label: '转发给其他设备…' }];
    if (online && it.dir === 'out' && (it.state === 'error' || it.state === 'cancelled')) items.push({ id: 'retry', label: '重新发送' });
    if (it.state === 'waiting') items.push({ id: 'cancel', label: '取消发送' });
    items.push({ type: 'separator' }, { id: 'remove', label: '从记录中删除' });
    const id = await nativeMenu(items);
    if (id === 'copy') copy();
    if (id === 'forward') openPicker({ text: it.text });
    if (id === 'retry') call('item:retry', it.key).catch(fail);
    if (id === 'cancel') call('item:cancel', it.key).catch(fail);
    if (id === 'remove') call('item:remove', it.key).catch(fail);
  };
  const extra = [];
  if (it.state === 'waiting') extra.push(html`<span>${it.note || '发送中…'}</span>`);
  if (it.state === 'error') extra.push(html`<span style="color:var(--red)">${it.message || '没发出去'}</span>`);
  if (it.state === 'cancelled') extra.push(html`<span>已取消</span>`);
  if (it.copied) extra.push(html`<span>已复制到剪贴板</span>`);
  if (it.stage === 'delivered') extra.push(html`<span>对方已取走</span>`);
  return html`<div class=${'row ' + it.dir + (flash ? ' flash' : '')} data-key=${it.key}>
    <div class="bubble-wrap" onContextMenu=${menu}>
      <div class=${'bubble ' + (it.state === 'waiting' ? 'waiting' : it.state === 'error' ? 'error' : '')}>
        ${F.splitLinks(it.text).map((p) => (typeof p === 'string' ? p
          : html`<a href=${p.url} onClick=${(e) => { e.preventDefault(); call('openExternal', p.url); }}>${p.url}</a>`))}
        <div class="bubble-tools">
          <button class="icon-btn" title=${copied ? '已复制' : '复制'} onClick=${copy}>${copied ? I.check() : I.copy()}</button>
          ${online && it.dir === 'out' && it.state === 'error' ? html`<button class="icon-btn" title="重新发送" onClick=${() => call('item:retry', it.key).catch(fail)}>${I.retry()}</button>` : null}
        </div>
      </div>
    </div>
    ${metaLine(it, showPeer, extra)}
  </div>`;
});

function statusOf(it) {
  const out = it.dir === 'out';
  const pct = it.bytes > 0 ? Math.min(100, (it.doneBytes / it.bytes) * 100) : it.state === 'done' ? 100 : 0;
  const multi = it.kind !== 'file';
  let line = '';
  if (it.state === 'running') {
    const parts = [`${F.fmtSize(it.doneBytes)} / ${F.fmtSize(it.bytes)}`];
    if (multi) parts.push(`${it.doneFiles} / ${it.fileCount} 个`);
    if (it.speed > 0) parts.push(`${F.fmtSize(it.speed)}/s`, `还要 ${F.fmtDuration((it.bytes - it.doneBytes) / it.speed)}`);
    line = it.stage === 'confirming' ? '等待对方确认接收…' : parts.join(' · ');
  } else if (it.state === 'waiting') {
    line = it.stage === 'scanning' ? '正在整理文件…' : it.note || '排队中…';
  }
  return { pct, line, out, multi };
}

const FileRow = memo(({ it, online, showPeer, flash }) => {
  const [noThumb, setNoThumb] = useState(false);
  const [showErr, setShowErr] = useState(false);
  const { pct, line, out, multi } = statusOf(it);
  const active = it.state === 'running' || it.state === 'waiting';
  const hasFiles = out ? true : !active && it.doneFiles > 0;
  const t = fileType(it.name);
  const isImg = F.IMAGE.test(it.name);
  const media = it.kind === 'file' && !noThumb && hasFiles && isImg;
  const smallThumb = it.kind === 'file' && !noThumb && hasFiles && !isImg && F.THUMB.test(it.name);
  const relay = it.route === 'relay';

  const act = async (id) => {
    try {
      if (id === 'open') await call('item:open', it.key);
      if (id === 'reveal') await call('item:reveal', it.key);
      if (id === 'ql') await call('item:quicklook', it.key);
      if (id === 'copy') { const n = await call('item:copy', it.key); toast(`已复制${n > 1 ? ` ${n} 个文件` : ''}，可以到${IS_MAC ? '访达' : '文件夹'}或聊天软件里粘贴`); }
      if (id === 'cancel') await call('item:cancel', it.key);
      if (id === 'retry') await call('item:retry', it.key);
      if (id === 'remove') await call('item:remove', it.key);
      if (id === 'forward') openPicker({ paths: await call('item:paths', it.key) });
      if (id === 'view') openLightbox(it.key);
    } catch (e) { fail(e); }
  };
  const menu = async (e) => {
    e.preventDefault();
    const items = [];
    if (hasFiles) {
      items.push({ id: 'open', label: it.kind === 'files' ? REVEAL : '打开' });
      if (IS_MAC && it.kind !== 'files') items.push({ id: 'ql', label: '快速查看' });
      if (it.kind !== 'files') items.push({ id: 'reveal', label: REVEAL });
      items.push({ id: 'copy', label: '复制' });
      items.push({ id: 'forward', label: '转发给其他设备…' });
      items.push({ type: 'separator' });
    }
    if (active || it.stage === 'onRelay') items.push({ id: 'cancel', label: it.stage === 'onRelay' ? '从中转站撤回' : '取消' });
    if (online && out && (it.state === 'error' || it.state === 'cancelled')) items.push({ id: 'retry', label: '重新发送' });
    items.push({ id: 'remove', label: '从记录中删除' });
    act(await nativeMenu(items));
  };
  const dragStart = (e) => {
    if (!hasFiles) return;
    e.preventDefault();
    selfDrag = true;
    lx.send('item:drag', it.key);
  };

  // footer: what happened, and the one thing to do next
  let state = null;
  let buttons = [];
  if (it.state === 'running') {
    state = html`<span class="state">${relay ? (out ? it.note || '正在上传到中转站…' : '正在从中转站取…') : out ? '正在发送…' : '正在接收…'}</span>`;
    buttons.push(html`<button class="btn sm" onClick=${() => act('cancel')}>取消</button>`);
  } else if (it.state === 'waiting') {
    state = html`<span class="state">等待中</span>`;
    buttons.push(html`<button class="btn sm" onClick=${() => act('cancel')}>取消</button>`);
  } else if (it.state === 'done') {
    if (out && it.stage === 'onRelay') {
      state = html`<span class="state relay">${I.server()}<span>${it.note}</span></span>`;
      buttons.push(html`<button class="btn sm" onClick=${() => act('cancel')}>撤回</button>`);
    } else {
      const bits = [];
      if (out) bits.push(it.stage === 'delivered' ? '对方已取走' : '已送达');
      else bits.push('已保存');
      if (it.elapsed >= 1 && it.stage !== 'delivered') bits.push(`用时 ${F.fmtDuration(it.elapsed)}`, `平均 ${F.fmtSize(it.bytes / it.elapsed)}/s`);
      if (it.copied) bits.push('已复制到剪贴板');
      state = html`<span class="state ok">${I.checkCircle()}<span>${bits.join(' · ')}</span></span>`;
      if (!out) buttons.push(html`<button class="btn sm" onClick=${() => act('open')}>${it.kind === 'files' ? '显示' : '打开'}</button>`);
    }
  } else if (it.state === 'error') {
    state = html`<span class="state err">${I.alert()}<span>${it.message || '失败'}</span></span>`;
    if (it.errors && it.errors.length) buttons.push(html`<button class="btn sm ghost" onClick=${() => setShowErr(!showErr)}>${showErr ? '收起' : '详情'}</button>`);
    if (online && out) buttons.push(html`<button class="btn sm" onClick=${() => act('retry')}>${I.retry()}重试</button>`);
    else if (!out && it.doneFiles > 0) buttons.push(html`<button class="btn sm" onClick=${() => act('open')}>打开</button>`);
  } else if (it.state === 'cancelled') {
    state = html`<span class="state">${it.note || '已取消'}</span>`;
    if (online && out) buttons.push(html`<button class="btn sm" onClick=${() => act('retry')}>重新发送</button>`);
  }

  const sub = [F.fmtSize(it.bytes), multi && it.fileCount ? `${it.fileCount} 个文件` : '', it.kind === 'file' && t.ext ? t.ext.toUpperCase() : ''].filter(Boolean).join(' · ');
  const thumbSrc = `lxf://thumb/${encodeURIComponent(it.key)}?s=760&v=${it.state === 'done' ? 1 : 0}`;
  return html`<div class=${'row ' + it.dir + (flash ? ' flash' : '')} data-key=${it.key}>
    <div class=${'card ' + it.state} onContextMenu=${menu} draggable=${hasFiles} onDragStart=${dragStart}
      onDblClick=${(e) => { if (hasFiles && !e.target.closest('button')) act('open'); }}
      title=${hasFiles ? `双击打开 · 可以直接拖到${IS_MAC ? '访达' : '文件夹'}或其他应用` : ''}>
      ${media ? html`<div class="card-media" onClick=${() => act(isImg ? 'view' : 'open')}>
          <img src=${thumbSrc} alt="" draggable=${false} onError=${() => setNoThumb(true)} />
        </div>` : null}
      <div class="card-main">
        ${smallThumb ? html`<div class="ficon thumb"><img src=${`lxf://thumb/${encodeURIComponent(it.key)}?s=160`} alt="" draggable=${false} onError=${() => setNoThumb(true)} /></div>`
          : html`<${FileIcon} name=${it.name} kind=${it.kind} />`}
        <div class="grow">
          <div class="fname" title=${it.name}>${it.name}</div>
          <div class="fsub">${sub}</div>
        </div>
        ${it.state === 'running' ? html`<div class="fpct">${Math.floor(pct)}%</div>` : null}
      </div>
      ${active ? html`<div class="card-progress">
          <div class=${'track' + (it.state === 'waiting' ? ' waiting' : '')}><i style=${{ width: pct.toFixed(1) + '%' }}></i></div>
          <div class="fstatus">${line}</div>
        </div>` : null}
      ${showErr && it.errors && it.errors.length ? html`<div class="errs">${it.errors.join('\n')}${it.failedCount > it.errors.length ? `\n……还有 ${it.failedCount - it.errors.length} 个` : ''}</div>` : null}
      <div class="card-foot">${state}${buttons}</div>
      ${hasFiles ? html`<div class="card-acts">
          ${IS_MAC && it.kind !== 'files' ? html`<button class="icon-btn" title="快速查看" onClick=${() => act('ql')}>${I.eye()}</button>` : null}
          <button class="icon-btn" title=${REVEAL} onClick=${() => act(it.kind === 'files' ? 'open' : 'reveal')}>${I.reveal()}</button>
          <button class="icon-btn" title="复制到剪贴板" onClick=${() => act('copy')}>${I.copy()}</button>
          <button class="icon-btn" title="更多" onClick=${menu}>${I.more()}</button>
        </div>` : null}
    </div>
    ${metaLine(it, showPeer)}
  </div>`;
});

// ---------- composer ----------
const drafts = new Map();

function Composer({ view, peer, targets }) {
  const [text, setText] = useState(drafts.get(view) || '');
  const ta = useRef();
  useEffect(() => { setText(drafts.get(view) || ''); }, [view]);
  useEffect(() => {
    composerApi.insert = (t) => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      el.setRangeText(t, el.selectionStart, el.selectionEnd, 'end');
      setText(el.value);
      drafts.set(view, el.value);
    };
    composerApi.focus = () => ta.current && ta.current.focus();
  }, [view]);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 200) + 'px';
  }, [text]);
  const off = !targets.length;
  const send = async () => {
    const t = text;
    if (!t.trim() || off) return;
    setText('');
    drafts.delete(view);
    stickToBottom = true;
    try { await call('send:text', { peerIds: targets.map((p) => p.id), text: t }); }
    catch (e) { drafts.set(view, t); setText(t); fail(e); }
  };
  const name = view === 'all' ? `${targets.length} 台设备` : peer ? peer.name : '';
  let hint = `${MOD}V 粘贴文件或截图 · Enter 发送，Shift+Enter 换行`;
  if (off) hint = '离线时不会排队或自动补发';
  return html`<footer class="composer">
    <div class=${'compose' + (off ? ' off' : '')}>
      <textarea ref=${ta} class="composer-input" rows="1" value=${text} disabled=${off}
        placeholder=${off ? '对方已离线，请上线后再发送' : `发消息给 ${name}…`}
        onInput=${(e) => { setText(e.currentTarget.value); drafts.set(view, e.currentTarget.value); }}
        onKeyDown=${(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); }
        }}></textarea>
      <div class="compose-bar">
        <button class="tool" disabled=${off} title=${`选择文件发送（${MOD}O）`} onClick=${() => pick('files')}>${I.clip()}文件</button>
        <button class="tool" disabled=${off} title="选择文件夹发送" onClick=${() => pick('folder')}>${I.folder()}文件夹</button>
        <button class="tool" disabled=${off} title="把剪贴板里的文件、截图或文字发过去" onClick=${() => pasteSend(true)}>${I.paste()}剪贴板</button>
        <span class="grow"></span>
        <span class="compose-hint">${hint}</span>
        <button class="send-btn" disabled=${off || !text.trim()} onClick=${send}>${I.send()}发送</button>
      </div>
    </div>
  </footer>`;
}

function DropOverlay({ view, peer, targets }) {
  let title;
  let sub;
  if (!view) { title = '松开，选择发给谁'; sub = '文件和文件夹都可以'; }
  else if (!targets.length) { title = '对方已离线'; sub = '松开不会发送'; }
  else if (view === 'all') { title = `松开，同时发给 ${targets.length} 台设备`; sub = targets.map((p) => p.name).join('、'); }
  else { title = `松开，发给 ${peer.name}`; sub = '文件和文件夹都可以'; }
  return html`<div class="drop"><div class=${'drop-box' + (view && !targets.length ? ' off' : '')}>
    <div class="hero">${I.upload()}</div><h3>${title}</h3><p>${sub}</p>
  </div></div>`;
}

// ---------- lightbox ----------
function imagesInView() {
  return buildList(store.items, store.selected || 'all', '')
    .filter((it) => it.type === 'batch' && it.kind === 'file' && F.IMAGE.test(it.name) && (it.dir === 'out' || it.state === 'done'));
}
function openLightbox(key) { set({ lightbox: key }); }
function stepLightbox(d) {
  const list = imagesInView();
  const i = list.findIndex((x) => x.key === store.lightbox);
  const next = list[i + d];
  if (next) set({ lightbox: next.key });
}

function Lightbox({ s }) {
  const it = s.items.get(s.lightbox);
  if (!it) return null;
  const list = imagesInView();
  const i = list.findIndex((x) => x.key === it.key);
  const act = (ch) => call(ch, it.key).then((n) => { if (ch === 'item:copy') toast('图片已复制'); }).catch(fail);
  return html`<div class="lightbox" onClick=${(e) => { if (e.target === e.currentTarget || e.target.classList.contains('lb-img')) set({ lightbox: null }); }}>
    <div class="lb-bar drag">
      <div class="lb-title">${it.name}<small>${it.dir === 'in' ? `来自 ${it.peerName}` : `发给 ${it.peerName}`} · ${F.fmtSize(it.bytes)} · ${F.fullTime(it.time)}</small></div>
      <button class="icon-btn" title="用默认应用打开" onClick=${() => act('item:open')}>${I.open()}</button>
      <button class="icon-btn" title=${REVEAL} onClick=${() => act('item:reveal')}>${I.reveal()}</button>
      <button class="icon-btn" title="复制图片" onClick=${() => act('item:copy')}>${I.copy()}</button>
      <button class="icon-btn" title="关闭（Esc）" onClick=${() => set({ lightbox: null })}>${I.x()}</button>
    </div>
    <div class="lb-img">
      <img src=${`lxf://file/${encodeURIComponent(it.key)}`} alt="" />
      ${i > 0 ? html`<button class="lb-nav prev" onClick=${() => stepLightbox(-1)}>${I.left()}</button>` : null}
      ${i >= 0 && i < list.length - 1 ? html`<button class="lb-nav next" onClick=${() => stepLightbox(1)}>${I.right()}</button>` : null}
    </div>
  </div>`;
}

// ---------- sheets ----------
function Sheets({ s }) {
  if (!s.sheet) return null;
  const t = s.sheet.type;
  const body = t === 'add' ? html`<${AddSheet} s=${s} />`
    : t === 'pick' ? html`<${PickSheet} s=${s} sheet=${s.sheet} />`
    : t === 'rename' ? html`<${RenameSheet} peer=${s.sheet.peer} />`
    : t === 'settings' ? html`<${SettingsSheet} key=${s.sheet.tab} s=${s} tab=${s.sheet.tab} />`
    : t === 'welcome' ? html`<${WelcomeSheet} s=${s} migrated=${s.sheet.migrated} />` : null;
  return html`<div class="scrim" onMouseDown=${(e) => { if (e.target === e.currentTarget && t !== 'welcome') closeSheet(); }}>${body}</div>`;
}

function SheetHead({ title }) {
  return html`<div class="sheet-head"><h2>${title}</h2><button class="icon-btn" title="关闭" onClick=${closeSheet}>${I.x()}</button></div>`;
}

function AddSheet({ s }) {
  const [addr, setAddr] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e && e.preventDefault();
    if (!addr.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const p = await call('peer:add', addr.trim());
      closeSheet();
      toast(`已连接 ${p.name}`);
      setTimeout(() => select(p.id), 200);
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return html`<form class="sheet" onSubmit=${go}>
    <${SheetHead} title="手动添加设备" />
    <div class="sheet-body">
      <p class="hint">一般不需要手动添加：同一网络里的设备会自动出现。如果网络屏蔽了广播（比如公司网络、VPN），可以直接输入对方的 IP。</p>
      <div class="field">
        <label>对方的 IP 地址</label>
        <input class="input mono" autoFocus placeholder="例如 192.168.1.10" value=${addr} onInput=${(e) => setAddr(e.currentTarget.value)} />
        ${err ? html`<p class="hint err">${err}</p>` : html`<p class="hint">对方可在「设置 → 接收」里查看地址。本机地址 ${s.self.ips.map(ip => ip + ':' + s.self.port).join('、') || '未知'}</p>`}
      </div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="btn" onClick=${closeSheet}>取消</button>
      <button type="submit" class="btn primary" disabled=${!addr.trim() || busy}>${busy ? '正在连接…' : '连接'}</button>
    </div>
  </form>`;
}

function RenameSheet({ peer }) {
  const [v, setV] = useState(peer.alias || peer.name);
  const save = async (e) => {
    e.preventDefault();
    await call('peer:alias', { id: peer.id, alias: v.trim() === peer.realName ? '' : v }).catch(fail);
    closeSheet();
  };
  return html`<form class="sheet" onSubmit=${save}>
    <${SheetHead} title="重命名设备" />
    <div class="sheet-body">
      <div class="field">
        <label>在这台电脑上显示为</label>
        <input class="input" autoFocus value=${v} maxLength="40" onInput=${(e) => setV(e.currentTarget.value)} />
        <p class="hint">只改本机上的显示名。它自己的名字是「${peer.realName}」。留空恢复原名。</p>
      </div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="btn" onClick=${closeSheet}>取消</button>
      <button type="submit" class="btn primary">保存</button>
    </div>
  </form>`;
}

function PickSheet({ s, sheet }) {
  const paths = sheet.paths || [];
  const text = sheet.text;
  const peers = s.peers.filter(p => p.route);
  const [sel, setSel] = useState(() => {
    const first = peers.find(p => p.id === store.selected)?.id
      || peers.find(p => p.id === s.lastTarget)?.id
      || (peers.length === 1 ? peers[0].id : null);
    return new Set(first ? [first] : []);
  });
  const toggle = (id) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id); else n.add(id);
    setSel(n);
  };
  const ids = peers.filter(p => sel.has(p.id)).map(p => p.id);
  const go = async () => {
    if (!ids.length) return;
    closeSheet();
    if (text) {
      stickToBottom = true;
      await call('send:text', { peerIds: ids, text }).catch(fail);
    } else await sendPaths(ids, paths, sheet.clip);
    if (ids.length === 1) select(ids[0]);
    else select('all');
  };
  const names = paths.map((p) => p.split(/[\\/]/).pop());
  const title = text ? '发送文字' : `发送 ${paths.length} 项`;
  return html`<div class="sheet">
    <${SheetHead} title=${title} />
    <div class="sheet-body">
      <div class="pick-files">
        ${text ? html`<div class="pick-file"><span>${text.length > 200 ? text.slice(0, 200) + '…' : text}</span></div>`
          : names.slice(0, 50).map((n) => html`<div class="pick-file"><${FileIcon} name=${n} kind=${/\.[^.]+$/.test(n) ? 'file' : 'folder'} /><span>${n}</span></div>`)}
        ${names.length > 50 ? html`<div class="pick-file faint">……还有 ${names.length - 50} 项</div>` : null}
      </div>
      <div class="field" style="margin-bottom:4px"><label>发给</label></div>
      ${peers.length ? peers.map((p) => html`<button class=${'pick-dev' + (sel.has(p.id) ? ' on' : '')} onClick=${() => toggle(p.id)}>
          <span class="check">${I.check()}</span>
          <${Avatar} p=${p} dot=${dotOf(p)} />
          <span class="dev-text"><span class="dev-name"><span>${p.name}</span></span><span class="dev-sub">${peerSub(p)}</span></span>
        </button>`) : html`<p class="hint">当前没有在线设备，请在对方电脑上打开 XYZ LanXfer。</p>`}
    </div>
    <div class="sheet-foot">
      <button class="btn" onClick=${closeSheet}>取消</button>
      <button class="btn primary" disabled=${!ids.length} onClick=${go}>${I.send()}发送${ids.length > 1 ? `给 ${ids.length} 台设备` : ''}</button>
    </div>
  </div>`;
}

function WelcomeSheet({ s, migrated }) {
  const done = () => { call('welcomed').catch(() => {}); closeSheet(); };
  const points = [
    [I.wifi, '自动发现', '同一个网络里打开了 XYZ LanXfer 的电脑会自动出现在左边。'],
    [I.upload, '拖进来就发', '文件、文件夹、截图都行，大文件断线后会自动续传。'],
    [I.inbox, '默认自动接收', '请仅在可信网络使用。需要逐次确认时，打开左下角的「接收前确认」。'],
    [I.server, '不在一个网络也能传', '设置一台 SSH 服务器做中转，在不同网络之间互传。'],
  ];
  return html`<div class="sheet">
    <div class="sheet-body" style="padding-top:26px">
      <div style="display:flex;flex-direction:column;align-items:center;text-align:center">
        <img src="assets/icon.png" style="width:84px;height:84px" alt="" />
        <h2 style="margin:14px 0 4px;font-size:20px">欢迎使用 XYZ LanXfer</h2>
        <p class="hint">这台电脑叫「${s.self.name}」，收到的文件会放在 <span class="path">${s.self.saveDir}</span></p>
      </div>
      <div style="margin:20px 0 6px;display:flex;flex-direction:column;gap:14px">
        ${points.map(([icon, t, d]) => html`<div style="display:flex;gap:14px;align-items:flex-start">
          <span class="hero soft" style="width:38px;height:38px;border-radius:11px">${icon()}</span>
          <div><div style="font-weight:600">${t}</div><div class="hint">${d}</div></div></div>`)}
      </div>
      ${migrated ? html`<p class="hint" style="margin-top:14px;padding:10px 12px;border-radius:10px;background:var(--green-soft);color:var(--text)">已沿用旧版 XYZ LanXfer 的设备名、接收文件夹和中转设置。旧版用的是另一个端口，两个版本可以同时运行；其他电脑都装上新版后，就可以把旧版删掉了。</p>` : null}
    </div>
    <div class="sheet-foot">
      <button class="btn" onClick=${() => { done(); openSettings('general'); }}>先看看设置</button>
      <button class="btn primary" onClick=${done}>开始使用</button>
    </div>
  </div>`;
}

// ---------- settings ----------
async function savePrefs(patch) {
  set({ prefs: { ...store.prefs, ...patch } });
  try { await call('settings:prefs', patch); } catch (e) { fail(e); }
}

function Toggle({ s, k, disabled, label }) {
  return html`<label class="switch"><input type="checkbox" role="switch" aria-label=${label} checked=${!!s.prefs[k]} disabled=${disabled}
    onChange=${(e) => savePrefs({ [k]: e.currentTarget.checked })} /><i></i></label>`;
}

function Row({ title, sub, children }) {
  return html`<div class="item"><div class="item-text"><div class="item-title">${title}</div>${sub ? html`<div class="item-sub">${sub}</div>` : null}</div>${children}</div>`;
}

function SettingsSheet({ s, tab: initial }) {
  const [tab, setTab] = useState(initial || 'general');
  const tabs = [['general', '通用', I.gear], ['receive', '接收', I.inbox], ['notify', '通知', I.bell], ['relay', '中转服务器', I.server], ['about', '关于与更新', I.info]];
  const page = tab === 'general' ? html`<${GeneralPage} s=${s} />`
    : tab === 'receive' ? html`<${ReceivePage} s=${s} />`
    : tab === 'notify' ? html`<${NotifyPage} s=${s} />`
    : tab === 'relay' ? html`<${RelayPage} s=${s} />` : html`<${AboutPage} s=${s} />`;
  return html`<div class="sheet wide">
    <${SheetHead} title="设置" />
    <div class="settings">
      <nav class="set-nav">${tabs.map(([id, label, icon]) => html`<button class=${tab === id ? 'on' : ''} onClick=${() => setTab(id)}>${icon()}${label}
        ${id === 'relay' && s.relay.status.state === 'auth' ? html`<i class="status-dot err" style="margin-left:auto"></i>` : null}</button>`)}</nav>
      <div class="set-page scroll">${page}</div>
    </div>
  </div>`;
}

function NameField({ s }) {
  const [v, setV] = useState(s.self.name);
  const save = async () => {
    if (!v.trim() || v.trim() === s.self.name) return;
    try { const n = await call('settings:name', v); toast(`已改名为「${n}」，其他设备几秒内就会看到`); } catch (e) { fail(e); setV(s.self.name); }
  };
  return html`<input class="input" value=${v} maxLength="40" onInput=${(e) => setV(e.currentTarget.value)} onBlur=${save}
    onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />`;
}

function GeneralPage({ s }) {
  const theme = s.prefs.theme || 'system';
  return html`
    <h3>本机</h3>
    <div class="group">
      <${Row} title="设备名称" sub="其他设备上显示的就是这个名字"><${NameField} s=${s} /><//>
    </div>
    <h3>启动和运行</h3>
    <div class="group">
      <${Row} title="开机时自动启动" sub="在后台安静运行，别的设备随时可以把文件发过来"><${Toggle} s=${s} k="openAtLogin" /><//>
      ${!IS_MAC ? html`<${Row} title="关闭窗口后继续在后台运行" sub="关掉后，关闭窗口就会退出 XYZ LanXfer，也就收不到文件了"><${Toggle} s=${s} k="runInBackground" /><//>` : null}
      <${Row} title=${IS_MAC ? '在菜单栏显示图标' : '在任务栏通知区域显示图标'} sub="可以把文件直接拖到图标上发送，也能看到最近收到的文件"><${Toggle} s=${s} k="showTray" /><//>
    </div>
    <h3>外观</h3>
    <div class="group">
      <${Row} title="主题">
        <div class="seg">${[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([v, l]) => html`<button class=${theme === v ? 'on' : ''} onClick=${() => savePrefs({ theme: v })}>${l}</button>`)}</div>
      <//>
    </div>`;
}

function ReceivePage({ s }) {
  const choose = async () => {
    try { const d = await call('settings:chooseDir'); if (d) toast(`以后收到的文件会放到 ${d}`); } catch (e) { fail(e); }
  };
  const ips = s.self.ips;
  return html`
    <h3>接收方式</h3>
    <div class="group">
      <${Row} title="接收前确认" sub="默认自动接收文件和文字。开启后，每次接收都需要你点「接收」，超时会拒绝。">
        <${Toggle} s=${s} k="confirmReceive" label="接收前确认" /><//>
      <${Row} title="暂停局域网接收" sub="拒绝新的直连请求。正在进行的传输和 SSH 中转不受影响。">
        <${Toggle} s=${s} k="lanPaused" label="暂停局域网接收" /><//>
    </div>
    <p class="hint">直连使用明文 HTTP，同一网络中的其他设备也能向你发送内容。请仅在可信网络使用自动接收。</p>
    <h3>保存位置</h3>
    <div class="group">
      <div class="item"><div class="item-text"><div class="item-title">接收文件夹</div><div class="path" style="margin-top:3px">${s.self.saveDir}</div></div>
        <button class="btn sm" onClick=${() => call('folder:open')}>打开</button>
        <button class="btn sm" onClick=${choose}>更改…</button></div>
      <${Row} title="按设备分文件夹保存" sub="收到的文件放在「接收文件夹 / 设备名」里，不同设备发来的分开放"><${Toggle} s=${s} k="perDeviceFolder" /><//>
    </div>
    <h3>收到之后</h3>
    <div class="group">
      <${Row} title="自动复制到剪贴板" sub=${`收到的文字，以及对方用「剪贴板」或 ${MOD}V 发来的文件和截图，会直接放进这台电脑的剪贴板`}><${Toggle} s=${s} k="autoClip" /><//>
      <${Row} title=${'收完后' + REVEAL} sub="每次收完文件都自动打开所在的文件夹"><${Toggle} s=${s} k="revealOnDone" /><//>
    </div>
    <h3>网络</h3>
    <div class="group">
      <div class="item"><div class="item-text"><div class="item-title">本机地址</div>
        <div class="item-sub mono selectable">${ips.length ? ips.map((ip) => `${ip}:${s.self.port}`).join('   ') : '没有连接网络'}</div></div>
        ${ips.length ? html`<button class="btn sm" onClick=${() => call('copyText', ips[0] + ':' + s.self.port).then(() => toast('已复制'))}>${I.copy()}复制</button>` : null}</div>
    </div>`;
}

function NotifyPage({ s }) {
  const [test, setTest] = useState(null);
  const run = async () => {
    setTest({ busy: true });
    try { setTest(await call('notify:test')); } catch (e) { setTest({ ok: false, error: e.message }); }
  };
  return html`
    <h3>通知</h3>
    <div class="group">
      <${Row} title="收到文件和消息时通知" sub="点通知会打开 XYZ LanXfer 并跳到那条记录。正在看那台设备的记录时不会打扰你"><${Toggle} s=${s} k="notify" /><//>
      <${Row} title="隐藏通知内容" sub="接收通知中不显示文件名和文字"><${Toggle} s=${s} k="privateNotifications" /><//>
      <${Row} title="提示音"><${Toggle} s=${s} k="sound" disabled=${!s.prefs.notify} /><//>
      <${Row} title="试一下" sub=${test && !test.busy ? (test.ok ? '通知已经弹出来了 ✓' : `没有弹出来：${test.error}`) : '发一条测试通知，看看系统有没有放行'}>
        <button class="btn sm" disabled=${test && test.busy} onClick=${run}>${I.bell()}发送测试通知</button>
      <//>
    </div>
    <p class="hint" style="margin:10px 4px">${IS_MAC ? '如果没有弹出通知，请打开「系统设置 › 通知 › XYZ LanXfer」，打开「允许通知」。' : '如果没有弹出通知，请打开「设置 › 系统 › 通知」，允许 XYZ LanXfer 发送通知。'}
      <a onClick=${() => call('notify:settings')}> 打开通知设置</a></p>`;
}

function RelayPage({ s }) {
  const r = s.relay;
  const c = r.config;
  const st = r.status;
  const [form, setForm] = useState({ target: c.target, dir: c.dir, port: String(c.port || 22) });
  const [editing, setEditing] = useState(!c.target);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [pwErr, setPwErr] = useState('');
  const save = async (patch) => {
    try {
      await call('settings:relay', { ...c, ...patch });
      return true;
    } catch (e) { fail(e); return false; }
  };
  const submit = async (e) => {
    e.preventDefault();
    if (await save({ enabled: true, target: form.target, dir: form.dir, port: Number(form.port) || 22 })) { setEditing(false); toast('中转设置已保存'); }
  };
  const setup = async (e) => {
    e.preventDefault();
    if (!pw) return;
    setBusy(true);
    setPwErr('');
    try { await call('relay:setup', pw); setPw(''); toast('免密登录设置好了'); } catch (x) { setPwErr(x.message); } finally { setBusy(false); }
  };
  let pill = ['未启用', ''];
  let msg = '不在同一个网络时，可以通过 SSH 服务器互传。两端都需在线并升级到 1.2.1 或更高版本。';
  if (c.enabled && c.mode === 'lan') { pill = ['只用局域网', '']; msg = '现在是「只用局域网」，文件不会经过服务器。'; }
  else if (c.enabled && c.target) {
    if (st.state === 'ok') { pill = ['已连接', 'ok']; msg = `上次同步：${F.ago(st.lastSync)}。经中转能联系到 ${st.devices} 台设备。` + (c.mode === 'relay' ? '现在是「只用中转」，所有文件都会经过服务器。' : '同一网络里的设备仍然直接传。'); }
    else if (st.state === 'unreachable') { pill = ['连不上', 'warn']; msg = '连不上中转服务器，请检查网络或 VPN。恢复连接后请重新发送。'; }
    else if (st.state === 'auth') { pill = ['需要设置', 'err']; msg = '服务器还不认识这台电脑。输入一次服务器密码，XYZ LanXfer 会自动设置免密登录，以后就不用再输了。'; }
    else if (st.state === 'error') { pill = ['出错了', 'err']; msg = '出错了：' + st.message; }
    else { pill = ['连接中…', '']; msg = '正在连接中转服务器…'; }
  }
  return html`
    <h3>中转服务器</h3>
    <div class="group">
      <${Row} title="启用中转" sub=${msg}>
        <span class=${'pill ' + pill[1]}>${pill[0]}</span>
        <label class="switch"><input type="checkbox" checked=${!!c.enabled}
          onChange=${(e) => { const on = e.currentTarget.checked; if (on && !c.target) { setEditing(true); } else save({ enabled: on }); }} /><i></i></label>
      <//>
      ${c.enabled && c.target ? html`<${Row} title="传输方式" sub="自动：同一网络直接传，不在时走服务器">
          <div class="seg">${[['auto', '自动'], ['lan', '只用局域网'], ['relay', '只用中转']].map(([m, l]) => html`<button class=${c.mode === m ? 'on' : ''} onClick=${() => save({ mode: m })}>${l}</button>`)}</div>
        <//>` : null}
    </div>
    ${c.enabled && st.state === 'auth' ? html`
      <h3>设置免密登录（只需要一次）</h3>
      <form class="group" onSubmit=${setup}>
        <div class="item"><div class="item-text"><div class="item-title">${c.target} 的密码</div>
          ${pwErr ? html`<div class="item-sub" style="color:var(--red)">${pwErr}。也可以在${r.shell}里手动运行下面的命令。</div>` : html`<div class="item-sub">密码只用这一次，不会保存</div>`}</div>
          <input class="input" type="password" style="width:180px" value=${pw} onInput=${(e) => setPw(e.currentTarget.value)} placeholder="服务器密码" />
          <button class="btn sm primary" disabled=${!pw || busy}>${busy ? '设置中…' : '设置'}</button>
        </div>
      </form>
      <details style="margin:10px 4px"><summary class="hint">手动设置</summary>
        <p class="hint">在这台电脑的「${r.shell}」里运行，按提示输入一次服务器密码：</p>
        <div class="cmd">${r.setup}</div>
        <button class="btn sm" onClick=${() => call('copyText', r.setup).then(() => toast('命令已复制'))}>${I.copy()}复制命令</button>
        <button class="btn sm" style="margin-left:6px" onClick=${() => call('relay:sync').then(() => toast('正在重试…')).catch(fail)}>设置好了，重试</button>
      </details>` : null}
    ${editing || c.target ? html`
      <h3>服务器</h3>
      <form class="group" onSubmit=${submit}>
        <div class="item"><div class="item-text"><div class="item-title">地址</div><div class="item-sub">用户名@服务器地址</div></div>
          <input class="input mono" placeholder="user@relay.example.com" value=${form.target} onInput=${(e) => { setEditing(true); setForm({ ...form, target: e.currentTarget.value }); }} /></div>
        <div class="item"><div class="item-text"><div class="item-title">服务器上的目录</div><div class="item-sub">留空就用主目录下的 XYZ LanXfer_relay</div></div>
          <input class="input mono" placeholder="~/Transfers" value=${form.dir} onInput=${(e) => { setEditing(true); setForm({ ...form, dir: e.currentTarget.value }); }} /></div>
        <div class="item"><div class="item-text"><div class="item-title">SSH 端口</div></div>
          <input class="input mono" style="width:90px" value=${form.port} onInput=${(e) => { setEditing(true); setForm({ ...form, port: e.currentTarget.value }); }} /></div>
        ${editing ? html`<div class="item" style="justify-content:flex-end"><button type="button" class="btn sm" onClick=${() => { setForm({ target: c.target, dir: c.dir, port: String(c.port || 22) }); setEditing(!c.target); }}>还原</button>
          <button class="btn sm primary" disabled=${!form.target.trim()}>保存并启用</button></div>` : null}
      </form>` : null}
    <p class="hint" style="margin:12px 4px">中转通过系统自带的 ssh 命令连接服务器，文件放在服务器目录下的 lanxfer2 子文件夹里，对方取走后自动删除，没人取的 14 天后清理。</p>`;
}

function AboutPage({ s }) {
  const quit = async () => {
    if (await confirmBox('退出 XYZ LanXfer？', '退出后，其他设备就不能给这台电脑发文件了。', '退出', true)) call('app:quit');
  };
  const keys = [
    [`${MOD}0`, '返回传输中心'], [`${MOD}O`, '选择文件发送'], [`${MOD}${IS_MAC ? '⇧' : 'Shift+'}V`, '发送剪贴板里的内容'], [`${MOD}V`, '在窗口里粘贴文件或截图就会发送'],
    [`${MOD}F`, '搜索记录'], [`${MOD}1 – 9`, '切换设备'], [`${MOD}N`, '手动添加设备'], [`${MOD},`, '设置'],
  ];
  const u = s.update || {};
  const plat = (p) => ({ 'darwin-arm64': 'Mac（Apple 芯片）', 'darwin-x64': 'Mac（Intel）', 'win32-x64': 'Windows' }[p] || p);
  const busy = u.state === 'downloading' || u.state === 'installing';
  const older = s.peers.filter((p) => p.route === 'lan' && p.version && F.cmpVer(p.version, s.self.version) < 0);
  return html`
    <div class="about">
      <img src="assets/icon.png" alt="" />
      <h2>XYZ LanXfer</h2>
      <div class="hint">版本 ${s.self.version} · ${F.osLabel(s.self.os)} ${s.self.arch}</div>
    </div>
    <h3>检查更新</h3>
    <div class="group">
      <${Row} title=${u.checking ? '正在检查 GitHub…' : u.offer ? '可更新至 ' + u.offer.version :
        u.checkError ? '无法检查新版本' : u.checkedAt ? '上次检查时已是最新版本' : '尚未检查 GitHub'}
        sub=${u.checkError || (u.offer ? '来源为 ' + u.offer.from + '，校验通过后安装并重启。' :
          u.checkedAt ? '上次检查 ' + F.fullTime(u.checkedAt) : '也可以从局域网获取已签名的更新。')}>
        <button class="btn sm" disabled=${busy || u.checking} onClick=${() => call('update:check').catch(fail)}>检查更新</button>
        ${u.offer ? html`<button class="btn sm primary" disabled=${busy || u.checking} onClick=${installUpdate}>
          ${u.state === 'downloading' ? Math.floor(u.progress * 100) + '%' : u.state === 'installing' ? '安装中…' : '立即更新'}</button>` : null}
      <//>
      ${u.state === 'error' ? html`<${Row} title="更新失败" sub=${u.message} />` : null}
      <${Row} title="每天自动检查 GitHub" sub="联网获取版本清单，点击更新才下载安装包。"><${Toggle} s=${s} k="autoUpdate" /><//>
      <${Row} title="开源项目">
        <button class="btn sm" onClick=${() => call('openExternal', 'https://github.com/jasminethurder/XYZ-LanXfer')}>GitHub ${I.open()}</button>
        <button class="btn sm" onClick=${() => call('openExternal', 'https://github.com/jasminethurder/XYZ-Suite')}>XYZ Suite ${I.open()}</button>
      <//>
      ${u.sharing && u.sharing.length ? html`<${Row} title="这台电脑可以给其他设备提供的更新"
          sub=${u.sharing.map((x) => `${plat(x.platform)} ${x.version}`).join('、') + (older.length ? `。局域网里有 ${older.length} 台设备的版本更旧，它们会看到更新提示。` : '')} />` : null}
    </div>
    <h3>快捷键</h3>
    <div class="group">${keys.map(([k, d]) => html`<div class="item" style="min-height:38px;padding:7px 14px"><div class="item-text">${d}</div><kbd>${k}</kbd></div>`)}</div>
    <h3>其他</h3>
    <div class="group">
      <${Row} title="清空全部聊天记录" sub="收到的文件不会被删除"><button class="btn sm" onClick=${() => clearHistory(null)}>清空…</button><//>
      <${Row} title="退出 XYZ LanXfer" sub="退出后就收不到文件了"><button class="btn sm danger" onClick=${quit}>${I.power()}退出</button><//>
    </div>`;
}

function Toasts({ toasts }) {
  return html`<div class="toasts">${toasts.map((t) => html`<div class="toast" key=${t.id}>
    <span class="grow">${t.text}</span>
    ${t.action ? html`<button onClick=${() => { t.action.fn(); set({ toasts: store.toasts.filter((x) => x.id !== t.id) }); }}>${t.action.label}</button>` : null}
    <button class="x" onClick=${() => set({ toasts: store.toasts.filter((x) => x.id !== t.id) })}>✕</button>
  </div>`)}</div>`;
}

// ---------- root ----------
function App() {
  const s = useStore();
  if (!s.ready) {
    return html`<div class="app"><aside class="sidebar"><div class="side-top drag"></div></aside><main class="main"><div class="head drag"></div></main></div>`;
  }
  const view = s.selected;
  const peer = view && view !== 'all' ? peerById(view) : null;
  const targets = targetsOf(view);
  const list = view ? buildList(s.items, view, s.search) : [];
  return html`
    <div class="app">
      <${Sidebar} s=${s} />
      <main class="main">
        <${Header} s=${s} view=${view} peer=${peer} list=${list} />
        ${view ? html`<${Thread} s=${s} view=${view} peer=${peer} list=${list} />`
          : html`<${Hub} s=${s} actions=${hubActions} />`}
        ${view ? html`<${Composer} key="composer" view=${view} peer=${peer} targets=${targets} />` : null}
        ${s.dragging ? html`<${DropOverlay} view=${view} peer=${peer} targets=${targets} />` : null}
      </main>
    </div>
    <${Sheets} s=${s} />
    ${s.lightbox ? html`<${Lightbox} s=${s} />` : null}
    <${Toasts} toasts=${s.toasts} />`;
}

render(html`<${App} />`, document.getElementById('root'));
boot().catch((e) => {
  document.getElementById('root').textContent = 'XYZ LanXfer 界面启动失败：' + e.message;
});
setInterval(() => set({}), 30000); // keep "x 分钟前" fresh
