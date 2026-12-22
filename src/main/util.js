'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

const randomId = (bytes = 8) => crypto.randomBytes(bytes).toString('hex');

// Files that only clutter the other side.
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*|\.localized|Icon\r)$/i;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?)$/i;
const THUMB_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?|pdf|mp4|mov|m4v|avi|mkv|psd|ai|key|pages|numbers|docx?|xlsx?|pptx?)$/i;

function fmtSize(n) {
  if (!(n > 0)) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return (n < 10 ? n.toFixed(1) : n.toFixed(0)) + ' ' + units[i];
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

// cleanName makes one path segment safe to create on this computer.
function cleanName(name) {
  let s = String(name || '').normalize('NFC');
  s = s.replace(/[\u0000-\u001f\u007f]/g, '');
  s = s.replace(/[\\/]/g, '_');
  if (IS_WIN) s = s.replace(/[:*?"<>|]/g, '_').replace(/[. ]+$/g, '');
  else if (IS_MAC) s = s.replace(/:/g, '_');
  s = s.trim();
  if (!s || s === '.' || s === '..') s = '未命名';
  if (IS_WIN && WIN_RESERVED.test(s)) s = '_' + s;
  if (Buffer.byteLength(s) > 240) {
    const ext = path.extname(s).slice(0, 20);
    let base = s.slice(0, s.length - ext.length);
    while (Buffer.byteLength(base + ext) > 240) base = base.slice(0, -1);
    s = base + ext;
  }
  return s;
}

// cleanRel turns a sender's relative path ("a/b/c.txt") into safe segments, or null if it escapes.
function cleanRel(rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter((p) => p && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) return null;
  return parts.map(cleanName);
}

function exists(p) {
  try { fs.lstatSync(p); return true; } catch (_) { return false; }
}

// uniquePath picks "name (1).ext" style names that are free on disk and not reserved by a running transfer.
function uniquePath(dir, name, reserved) {
  const ext = path.extname(name);
  const base = ext && ext.length < name.length ? name.slice(0, -ext.length) : name;
  const e = ext && ext.length < name.length ? ext : '';
  for (let i = 0; i < 100000; i++) {
    const candidate = path.join(dir, i === 0 ? base + e : `${base} (${i})${e}`);
    const key = candidate.toLowerCase();
    if ((!reserved || !reserved.has(key)) && !exists(candidate) && !exists(candidate + '.lxpart')) {
      if (reserved) reserved.add(key);
      return candidate;
    }
  }
  throw new Error('找不到可用的文件名');
}

function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.flush = () => { if (t) { clearTimeout(t); t = null; fn(); } };
  return wrapped;
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp-' + process.pid;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// shq quotes a value for a POSIX shell.
const shq = (s) => "'" + String(s).replace(/'/g, `'\\''`) + "'";

// cmpVer compares dotted versions; negative when a is older than b.
function cmpVer(a, b) {
  const x = String(a || '0').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const y = String(b || '0').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

function osLabel(os) {
  return { darwin: 'Mac', win32: 'Windows', windows: 'Windows', linux: 'Linux' }[os] || os || '';
}

const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{3,63}$/i.test(id) &&
  !Object.hasOwn(Object.prototype, id);
const validRelay = c => /^(?:[a-z0-9_][a-z0-9_.-]*@)?[a-z0-9_][a-z0-9_.-]*$/i.test(c.target) &&
  Number.isInteger(c.port) && c.port > 0 && c.port <= 65535;

module.exports = {
  validId, validRelay,
  IS_MAC, IS_WIN, randomId, JUNK, IMAGE_EXT, THUMB_EXT, fmtSize, cleanName, cleanRel, exists, uniquePath,
  debounce, writeJsonAtomic, readJson, sleep, shq, osLabel, cmpVer,
};
