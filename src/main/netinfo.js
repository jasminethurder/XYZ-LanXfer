'use strict';
const os = require('os');

// Addresses that are not a real LAN: link-local, and the fake-IP range proxy tools (Clash, Surge) use for TUN.
function ignorable(ip) {
  return ip.startsWith('169.254.') || /^198\.1[89]\./.test(ip) || ip.startsWith('127.');
}

function rank(ip) {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
  return 3;
}

function toInt(ip) {
  return ip.split('.').reduce((a, b) => ((a << 8) | (Number(b) & 255)) >>> 0, 0);
}
function toIp(n) {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

// interfaces lists this computer's usable IPv4 interfaces, best first.
function interfaces() {
  const out = [];
  const all = os.networkInterfaces();
  for (const [name, list] of Object.entries(all)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || ignorable(a.address)) continue;
      const ip = toInt(a.address);
      const mask = toInt(a.netmask || '255.255.255.0');
      const broadcast = toIp((ip & mask) | (~mask >>> 0));
      out.push({ name, address: a.address, netmask: a.netmask, broadcast, mask, net: (ip & mask) >>> 0 });
    }
  }
  out.sort((a, b) => rank(a.address) - rank(b.address));
  return out;
}

const ips = () => interfaces().map((i) => i.address);

// sameSubnet tells whether an address is directly on one of our networks.
function sameSubnet(ip) {
  const n = toInt(ip);
  return interfaces().some((i) => ((n & i.mask) >>> 0) === i.net);
}

module.exports = { interfaces, ips, sameSubnet, ignorable };
