'use strict';
const http = require('http');

// The peer API other LanXfer devices talk to. Every handler lives in the engine; this only routes.
function createServer(engine) {
  const server = http.createServer(async (req, res) => {
    const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    res.setHeader('Cache-Control', 'no-store');
    try {
      const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean);
      if (req.headers.origin) return send(res, 403, { error: '仅支持桌面客户端' });
      if (parts[0] !== 'v1') return send(res, 404, { error: 'not found' });
      const [, a, id, b, i] = parts;

      if (req.method === 'GET' && a === 'info') return send(res, 200, engine.helloInfo());

      if (req.method === 'GET' && a === 'update' && id) {
        if (!engine.updater) return send(res, 404, { error: 'no updates' });
        return engine.updater.serve(decodeURIComponent(id), req, res);
      }

      if (req.method === 'POST' && a === 'hello') {
        const body = await readJson(req);
        engine.onHttpHello(body, remote);
        return send(res, 200, engine.helloInfo());
      }

      if (req.method === 'POST' && a === 'text') {
        const body = await readJson(req);
        await authorize(engine, body, remote, 'text', res);
        engine.onHttpHello(body.from, remote);
        await engine.incomingText(body, 'lan');
        return send(res, 200, { ok: true });
      }

      if (a === 'batch') {
        if (req.method === 'POST' && !id) {
          const body = await readJson(req, 64 << 20);
          await authorize(engine, body, remote, 'batch', res);
          engine.onHttpHello(body.from, remote);
          const out = await engine.incomingOffer(body, 'lan');
          engine.inRt.get(body.id).remote = remote;
          return send(res, 200, out);
        }
        const active = engine.inRt.get(id);
        if (active && active.remote !== remote) return send(res, 403, { error: '发送地址不匹配' });
        if (req.method === 'PUT' && b === 'file') {
          const offset = Number(req.headers['x-offset'] || 0);
          return await engine.incomingFile(id, Number(i), offset, req, res);
        }
        if (req.method === 'GET' && b === 'file') {
          return send(res, 200, engine.incomingFileStatus(id, Number(i)));
        }
        if (req.method === 'POST' && b === 'finish') {
          const body = await readJson(req);
          return send(res, 200, await engine.incomingFinish(id, body));
        }
        if (req.method === 'POST' && b === 'cancel') {
          const body = await readJson(req);
          const pending = engine.prompting;
          if (pending?.id === id && pending.remote === remote) pending.controller.abort();
          const outgoing = engine.history.get('out:' + id);
          if (outgoing && (outgoing.peerId !== body.from?.id || engine.peers.get(outgoing.peerId)?.addr?.split(':')[0] !== remote)) {
            return send(res, 403, { error: '接收地址不匹配' });
          }
          engine.cancelFromPeer(id, body);
          return send(res, 200, { ok: true });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, e.status || 500, { error: e.status && e.status < 500 ? e.message : '接收端处理失败，请检查保存位置和可用空间' });
    }
  });
  server.keepAliveTimeout = 30000;
  server.requestTimeout = 0;      // big uploads take as long as they take
  server.headersTimeout = 20000;
  return server;
}

function send(res, status, body) {
  if (res.headersSent) return;
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
  res.end(data);
}

function readJson(req, limit = 4 << 20) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (_) {
        reject(Object.assign(new Error('bad json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// Only the LAN entry points prompt. A relay is configured explicitly and drains its mailbox separately.
async function authorize(engine, body, remote, type, res) {
  const { validId } = require('./util');
  const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!validId(body?.from?.id) || typeof body.id !== 'string' || !/^[a-f0-9]{4,64}$/i.test(body.id)) reject(400, '传输标识无效');
  if (type === 'batch' && (!Array.isArray(body.files) || body.files.some(f => !Number.isSafeInteger(f?.size) || f.size < 0))) reject(400, '文件清单无效');
  const active = engine.inRt.get(body.id);
  if (active) {
    if (type === 'batch' && active.remote === remote) return;
    reject(409, '传输标识重复');
  }
  const mode = engine.config.get('prefs').receiveMode;
  if (mode === 'paused') reject(403, '对方暂停了局域网接收');
  if (mode === 'auto') return;
  if (engine.prompting) reject(429, '对方正在确认另一个传输，请稍后重试');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  res.once('close', () => controller.abort());
  engine.prompting = { id: body.id, remote, controller };
  try {
    const ok = await engine.confirmReceive?.({ type, body, remote, signal: controller.signal });
    if (!ok || controller.signal.aborted || engine.config.get('prefs').receiveMode === 'paused') reject(403, '对方未接受此次传输');
  } finally {
    clearTimeout(timer);
    engine.prompting = null;
  }
}

module.exports = { createServer, send };
