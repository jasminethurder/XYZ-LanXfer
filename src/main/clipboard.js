'use strict';
// The system clipboard beyond plain text: copied files and folders, and screenshots.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { clipboard, nativeImage } = require('electron');
const { IMAGE_EXT } = require('./util');

// Finder puts one pasteboard item per copied file, each with a file URL.
const JXA_READ = `function run() {
  ObjC.import('AppKit');
  var items = $.NSPasteboard.generalPasteboard.pasteboardItems;
  var out = [];
  if (items && !items.isNil()) {
    for (var i = 0; i < items.count; i++) {
      var s = items.objectAtIndex(i).stringForType('public.file-url');
      if (!s || s.isNil()) continue;
      var u = $.NSURL.URLWithString(s);
      if (!u || u.isNil() || !u.isFileURL) continue;
      var f = u.filePathURL;
      if (f && !f.isNil()) out.push(ObjC.unwrap(f.path));
    }
  }
  return JSON.stringify(out);
}`;

// One picture: the file for Finder plus the image itself for apps that paste pictures.
const JXA_WRITE_IMAGE = `function run(argv) {
  ObjC.import('AppKit');
  var pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  var item = $.NSPasteboardItem.alloc.init;
  item.setStringForType($.NSURL.fileURLWithPath(argv[0]).absoluteString, 'public.file-url');
  var img = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
  if (img && !img.isNil()) item.setDataForType(img.TIFFRepresentation, 'public.tiff');
  pb.writeObjects($.NSArray.arrayWithObject(item));
  return 'ok';
}`;

// Several files: the filenames list, which macOS turns into one file URL item per file.
// (Writing NSURL / NSPasteboardItem objects directly loses some of them.)
const JXA_WRITE = `function run(argv) {
  ObjC.import('AppKit');
  var pb = $.NSPasteboard.generalPasteboard;
  var t = 'NSFilenamesPboardType';
  pb.declareTypesOwner($.NSArray.arrayWithObject(t), $());
  var arr = $.NSMutableArray.array;
  for (var i = 0; i < argv.length; i++) arr.addObject($(argv[i]));
  pb.setPropertyListForType(arr, t);
  return String(pb.pasteboardItems.count);
}`;

function exec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true, maxBuffer: 16 << 20, encoding: 'utf8', ...opts }, (err, out) => {
      if (err) reject(err); else resolve(out);
    });
  });
}

const PS = (script) => ['-NoProfile', '-NonInteractive', '-STA', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script];

async function readFiles() {
  try {
    if (process.platform === 'darwin') {
      const out = await exec('osascript', ['-l', 'JavaScript', '-e', JXA_READ]);
      return JSON.parse(out.trim() || '[]').filter((p) => fs.existsSync(p));
    }
    if (process.platform === 'win32') {
      const out = await exec('powershell.exe', PS('Add-Type -AssemblyName System.Windows.Forms; $f=[Windows.Forms.Clipboard]::GetFileDropList(); ConvertTo-Json -Compress @($f)'));
      const list = JSON.parse(out.trim() || '[]');
      return (Array.isArray(list) ? list : [list]).filter((p) => typeof p === 'string' && fs.existsSync(p));
    }
    const uris = clipboard.read('text/uri-list') || '';
    return uris.split(/\r?\n/).filter((u) => u.startsWith('file://')).map((u) => decodeURIComponent(new URL(u).pathname)).filter((p) => fs.existsSync(p));
  } catch (_) {
    return [];
  }
}

function writeText(text) {
  clipboard.writeText(String(text));
}

// writeFiles puts files on the clipboard so ⌘V / Ctrl+V in Finder, Explorer or a chat app pastes them.
function writeFiles(paths) {
  const list = (paths || []).filter((p) => fs.existsSync(p));
  if (!list.length) return;
  if (list.length === 1 && IMAGE_EXT.test(list[0])) {
    const img = nativeImage.createFromPath(list[0]);
    if (!img.isEmpty()) {
      if (process.platform === 'darwin') {
        exec('osascript', ['-l', 'JavaScript', '-e', JXA_WRITE_IMAGE, list[0]]).catch(() => clipboard.writeImage(img));
        return;
      }
      clipboard.writeImage(img);
      return;
    }
  }
  if (process.platform === 'darwin') {
    exec('osascript', ['-l', 'JavaScript', '-e', JXA_WRITE, ...list]).catch(() => {});
  } else if (process.platform === 'win32') {
    exec('powershell.exe', PS('Add-Type -AssemblyName System.Windows.Forms; $c=New-Object System.Collections.Specialized.StringCollection; foreach($p in ($env:LANXFER_PATHS | ConvertFrom-Json)){ [void]$c.Add($p) }; [Windows.Forms.Clipboard]::SetFileDropList($c)'),
      { env: { ...process.env, LANXFER_PATHS: JSON.stringify(list) } }).catch(() => {});
  } else {
    clipboard.writeBuffer('text/uri-list', Buffer.from(list.map((p) => 'file://' + encodeURI(p)).join('\r\n')));
  }
}

const pad = (n) => String(n).padStart(2, '0');

// readForSend says what is on the clipboard, in the order a person would expect: files, a picture, then text.
async function readForSend() {
  const files = await readFiles();
  if (files.length) return { kind: 'files', paths: files };
  const img = clipboard.readImage();
  if (img && !img.isEmpty()) {
    const d = new Date();
    const dir = path.join(os.tmpdir(), 'LanXfer-clip');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `截图 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.png`);
    fs.writeFileSync(file, img.toPNG());
    return { kind: 'image', paths: [file] };
  }
  const text = clipboard.readText();
  if (text && text.trim()) return { kind: 'text', text };
  return { kind: 'empty' };
}

module.exports = { readFiles, writeText, writeFiles, readForSend };
