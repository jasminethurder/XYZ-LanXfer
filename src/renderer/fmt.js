export function fmtSize(n) {
  if (!(n > 0)) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return (n < 10 ? n.toFixed(1) : n.toFixed(0)) + ' ' + units[i];
}

export function fmtDuration(sec) {
  if (!isFinite(sec) || sec < 0) return '';
  if (sec < 1) return '不到 1 秒';
  if (sec < 60) return Math.round(sec) + ' 秒';
  if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + Math.round(sec % 60) + ' 秒';
  return Math.floor(sec / 3600) + ' 小时 ' + Math.round((sec % 3600) / 60) + ' 分';
}

export function ago(ms) {
  if (!ms) return '很久以前';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
  return new Date(ms).toLocaleDateString('zh-CN');
}

const pad = (n) => String(n).padStart(2, '0');
export const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fullTime = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false });

export function dayLabel(ms) {
  const d = new Date(ms);
  const today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400e3);
  if (days === 0) return '今天';
  if (days === 1) return '昨天';
  const wk = '日一二三四五六'[d.getDay()];
  if (days < 7) return `星期${wk}`;
  if (d.getFullYear() === today.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 星期${wk}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export const osLabel = (os) => ({ darwin: 'Mac', win32: 'Windows', windows: 'Windows', linux: 'Linux' }[os] || '');

export function hue(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return [218, 250, 162, 192, 328, 22, 280, 140, 200, 350][h % 10];
}

export const IMAGE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?)$/i;
export const THUMB = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?|pdf|mp4|mov|m4v|psd|key|pages|numbers|docx?|xlsx?|pptx?)$/i;

const URL_RE = /(https?:\/\/[^\s<>"'，。、！？；：）】」]+)/g;
export function splitLinks(text) {
  const parts = [];
  let last = 0;
  String(text).replace(URL_RE, (m, _u, idx) => {
    if (idx > last) parts.push(text.slice(last, idx));
    parts.push({ url: m });
    last = idx + m.length;
    return m;
  });
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function cmpVer(a, b) {
  const x = String(a || '0').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const y = String(b || '0').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}
