'use strict';
const dgram = require('dgram');
const { EventEmitter } = require('events');
const netinfo = require('./netinfo');

const MCAST = '239.255.70.88';

// Discovery finds other LanXfer devices on the same network with UDP broadcast and multicast.
class Discovery extends EventEmitter {
  constructor({ port, hello }) {
    super();
    this.port = port;
    this.hello = hello; // () => object announced to everyone
    this.sock = null;
    this.timer = null;
    this.burstUntil = 0;
    this.ifaceKey = '';
    this.lastReply = new Map();
  }

  start() {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock = sock;
    sock.on('error', (e) => {
      this.emit('log', 'discovery error: ' + e.message);
    });
    sock.on('message', (buf, rinfo) => this.onMessage(buf, rinfo));
    sock.bind(this.port, () => {
      try { sock.setBroadcast(true); } catch (_) {}
      try { sock.setMulticastTTL(2); sock.setMulticastLoopback(true); } catch (_) {}
      this.joinGroups();
      this.burst();
      this.loop();
    });
  }

  joinGroups() {
    const ifaces = netinfo.interfaces();
    const key = ifaces.map((i) => i.address).join(',');
    if (key === this.ifaceKey) return false;
    this.ifaceKey = key;
    for (const i of ifaces) {
      try { this.sock.addMembership(MCAST, i.address); } catch (_) {}
    }
    return true;
  }

  burst() {
    this.burstUntil = Date.now() + 20000;
    this.announce();
  }

  loop() {
    clearTimeout(this.timer);
    const changed = this.joinGroups();
    if (changed) this.burst();
    else this.announce();
    const wait = Date.now() < this.burstUntil ? 2500 : 7000;
    this.timer = setTimeout(() => this.loop(), wait);
  }

  send(msg, addr) {
    if (!this.sock) return;
    const buf = Buffer.from(JSON.stringify(msg));
    this.sock.send(buf, this.port, addr, () => {});
  }

  announce(type = 'hello') {
    const msg = { ...this.hello(), t: type };
    const seen = new Set(['255.255.255.255', MCAST]);
    for (const i of netinfo.interfaces()) seen.add(i.broadcast);
    for (const addr of seen) this.send(msg, addr);
  }

  onMessage(buf, rinfo) {
    let msg;
    try { msg = JSON.parse(buf.toString('utf8')); } catch (_) { return; }
    if (!msg || msg.app !== 'lanxfer' || msg.proto !== 1 || !msg.id) return;
    const me = this.hello();
    if (msg.id === me.id) return;
    if (msg.t === 'bye') {
      this.emit('bye', msg);
      return;
    }
    this.emit('hello', msg, rinfo.address);
    // Answer someone new right away so both sides see each other within a second.
    if (msg.t === 'hello' && !msg.reply) {
      const last = this.lastReply.get(msg.id) || 0;
      if (Date.now() - last > 3000) {
        this.lastReply.set(msg.id, Date.now());
        this.send({ ...me, t: 'hello', reply: true }, rinfo.address);
      }
    }
  }

  stop() {
    clearTimeout(this.timer);
    if (!this.sock) return;
    try { this.announce('bye'); } catch (_) {}
    const s = this.sock;
    this.sock = null;
    setTimeout(() => { try { s.close(); } catch (_) {} }, 150);
  }
}

module.exports = { Discovery };
