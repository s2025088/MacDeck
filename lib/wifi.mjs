import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function detectWifiInterface() {
  try {
    const { stdout } = await run('/usr/sbin/networksetup', ['-listallhardwareports'], {
      timeout: 3000,
    });
    return /^Hardware Port: Wi-Fi\r?\nDevice: (en\d+)\r?$/m.exec(stdout)?.[1] ?? null;
  } catch {
    return null;
  }
}

function ipv4Number(ip) {
  return ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);
}

// Require a contiguous mask, usable host address and a subnet wholly inside RFC 1918.
function privateSubnet(address, netmask) {
  if (typeof address !== 'string' || typeof netmask !== 'string') return null;
  if (!isIPv4(address) || !isIPv4(netmask)) return null;
  const [a, b] = address.split('.').map(Number);
  let maxHostBits;
  if (a === 10) maxHostBits = 24;
  else if (a === 172 && b >= 16 && b <= 31) maxHostBits = 20;
  else if (a === 192 && b === 168) maxHostBits = 16;
  else return null;

  const mask = ipv4Number(netmask);
  const hostMask = ~mask >>> 0;
  if (hostMask < 3 || hostMask >= 2 ** maxHostBits || (hostMask & (hostMask + 1)) !== 0) return null;
  const ip = ipv4Number(address);
  const host = ip & hostMask;
  if (host === 0 || host === hostMask) return null;
  return (ip & mask) >>> 0;
}

export function wifiAddress(interfaces = networkInterfaces(), name = 'en0') {
  if (typeof name !== 'string' || !/^en\d+$/.test(name) || !Array.isArray(interfaces?.[name])) return null;
  for (const entry of interfaces[name]) {
    if (entry?.family !== 'IPv4' || entry.internal !== false) continue;
    const { address, netmask } = entry;
    if (privateSubnet(address, netmask) !== null) return { address, netmask };
  }
  return null;
}

export function isLocalPeer(remoteAddress, wifi) {
  const subnet = privateSubnet(wifi?.address, wifi?.netmask);
  return subnet !== null && privateSubnet(remoteAddress, wifi.netmask) === subnet;
}
