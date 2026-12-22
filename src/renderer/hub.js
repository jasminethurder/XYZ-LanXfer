import { html, I, FileIcon } from './icons.js';
import * as F from './fmt.js';
import { useState } from './vendor/hooks.js';

const active = it => it.state === 'running' || it.state === 'waiting';
const filters = [
  ['全部', () => true],
  ['进行中', active],
  ['已完成', it => it.state === 'done'],
  ['未完成', it => it.state === 'error' || it.state === 'cancelled'],
];

function Transfer({ it, actions, online }) {
  const { statusOf, perform, jump } = actions;
  const { pct, line } = statusOf(it);
  const sending = it.dir === 'out';
  const text = it.type === 'text';
  const running = it.state === 'running';
  const done = it.state === 'done';
  const state = it.stage === 'onRelay' ? '等待取走' : it.stage === 'confirming' && running ? '等待确认'
    : running ? Math.floor(pct) + '%' : done ? '已完成' : it.state === 'error' ? '失败'
    : it.state === 'waiting' ? '排队中' : '已取消';
  const button = active(it) ? ['cancel', I.x, '取消传输']
    : !done && sending ? ['retry', I.retry, '重新发送']
    : text ? ['copy', I.copy, '复制文字'] : ['reveal', I.reveal, '显示文件位置'];
  const disabled = button[0] === 'retry' && !online;
  const label = disabled ? '对方已离线，请上线后重试' : button[2];
  const name = text ? it.text : it.name;
  const meta = [(sending ? '发给 ' : '来自 ') + it.peerName, text ? '文字' : F.fmtSize(it.bytes),
    F.dayLabel(it.time) + ' ' + F.hhmm(it.time)];
  return html`<div class=${'transfer ' + it.state}>
    <button class="transfer-body" title=${'查看记录 · ' + name.slice(0, 180)} onClick=${() => jump(it)}>
      <span class="file-symbol">${text ? I.message() : html`<${FileIcon} name=${name} kind=${it.kind} />`}</span>
      <span class="grow">
        <span class="transfer-name">${name}</span>
        <span class="transfer-info">${meta.join('   ·   ')}</span>
        ${running ? html`<span class="track"><i style=${{width: pct + '%'}}></i></span>` : null}
      </span>
    </button>
    <div class="transfer-side" title=${it.message || line || state}>
      <span>${done && it.stage !== 'onRelay' ? I.checkCircle() : it.state === 'error' ? I.alert() : null}${state}</span>
      ${running && it.speed ? html`<small>${F.fmtSize(it.speed)}/s</small>` : null}
    </div>
    <button class="icon-btn" disabled=${disabled} title=${label} aria-label=${label} onClick=${() => perform(button[0], it)}>${button[1]()}</button>
  </div>`;
}

export function Hub({ s, actions }) {
  const [filter, setFilter] = useState(0);
  const all = Array.from(s.items.values());
  const today = new Date().setHours(0, 0, 0, 0);
  const volumes = { in: 0, out: 0 };
  let speed = 0;
  for (const it of all) {
    if (it.state === 'running') speed += it.speed || 0;
    if (it.state === 'done' && (it.endedAt || it.time) >= today) volumes[it.dir] += it.bytes || 0;
  }
  const q = s.search?.trim().toLowerCase();
  const rows = all.filter(it => filters[filter][1](it) &&
    (!q || [it.name, it.origName, it.text, it.peerName].some(v => v?.toLowerCase().includes(q))));
  rows.sort((a, b) => Number(active(b)) - Number(active(a)) || b.time - a.time);
  const online = new Set(s.peers.filter(p => p.route).map(p => p.id));
  const peers = online.size;
  const stats = [
    ['今日发送', I.upload, F.fmtSize(volumes.out)],
    ['今日接收', I.download, F.fmtSize(volumes.in)],
    ['实时速度', I.activity, F.fmtSize(speed) + '/s'],
  ];
  return html`<div class="hub scroll"><div class="hub-inner">
    <section class="launch">
      <div class="launch-copy">
        <h1>拖入文件，选择设备</h1>
        <p>${peers ? '也可以发送文件夹、截图和剪贴板内容' : '在同一网络的另一台电脑上打开 XYZ LanXfer'}</p>
        <div>
          <button class="btn primary" disabled=${!peers} onClick=${() => actions.pick('files')}>${I.plus()}选择文件</button>
          <button class="btn" disabled=${!peers} onClick=${() => actions.pick('folder')}>${I.folder()}文件夹</button>
          <button class="btn" disabled=${!peers} onClick=${actions.clipboard}>${I.paste()}剪贴板</button>
        </div>
      </div>
    </section>
    <div class="stats">${stats.map(([label, icon, value], index) => html`<div>
      <span class=${'stat-icon tone-' + index}>${icon()}</span>
      <div><span>${label}</span><b>${value}</b></div>
    </div>`)}</div>
    <section class="activity">
      <div class="activity-top">
        <h2>传输记录</h2>
        <nav class="seg">${filters.map(([name], i) => html`<button class=${i === filter ? 'on' : ''} aria-pressed=${i === filter}
          onClick=${() => setFilter(i)}>${name}</button>`)}</nav>
      </div>
      ${rows.length ? rows.slice(0, s.limit).map(it => html`<${Transfer} key=${it.key} it=${it} actions=${actions} online=${online.has(it.peerId)} />`)
        : html`<div class="no-activity">${q ? I.search() : I.inbox()}
          <b>${q ? '没有匹配的记录' : filter ? '暂无此类传输' : '还没有传输记录'}</b>
          <span>${q ? '试试其他文件名、设备名或文字' : peers ? '选择左侧的设备，开始传文件或发消息' : '设备会自动出现在左侧，也可以用 IP 地址连接'}</span>
          ${!peers && !q ? html`<button class="btn" onClick=${actions.add}>${I.plus()}添加设备</button>` : null}
        </div>`}
      ${rows.length > s.limit ? html`<button class="btn more-history" onClick=${actions.more}>显示更多</button>` : null}
    </section>
  </div></div>`;
}
