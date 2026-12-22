'use strict';
// Dev helper: drive a running LanXfer window over the Chrome DevTools Protocol.
//   electron . --remote-debugging-port=9333
//   node scripts/cdp.js 9333 shot out.png
//   node scripts/cdp.js 9333 eval "document.title"
const fs = require('fs');

async function main() {
  const [port, cmd, ...rest] = process.argv.slice(2);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = cmd === 'main' ? list[0] : list.find((t) => t.type === 'page' && t.url.startsWith('lxf://app'));
  if (!page) throw new Error('no LanXfer page: ' + JSON.stringify(list.map((t) => t.url)));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  if (cmd === 'shot') {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(rest[0], Buffer.from(r.data, 'base64'));
    console.log('saved', rest[0]);
  } else if (cmd === 'eval') {
    const r = await send('Runtime.evaluate', { expression: rest.join(' '), awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 2000));
    else console.log(JSON.stringify(r.result.value, null, 1));
  } else if (cmd === 'main') {
    // main process over --inspect: node scripts/cdp.js 9229 main "expression"
    const r = await send('Runtime.evaluate', { expression: rest.join(' '), awaitPromise: true, returnByValue: true, includeCommandLineAPI: true });
    if (r.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 2000));
    else console.log(JSON.stringify(r.result.value, null, 1));
  } else if (cmd === 'console') {
    await send('Runtime.enable');
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.method === 'Runtime.consoleAPICalled') console.log(msg.params.type, msg.params.args.map((a) => a.value ?? a.description).join(' '));
      if (msg.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(msg.params.exceptionDetails).slice(0, 1500));
    };
    await new Promise((r) => setTimeout(r, Number(rest[0] || 3000)));
  }
  ws.close();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
