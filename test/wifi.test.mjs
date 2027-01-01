import assert from 'node:assert/strict';
import test from 'node:test';
import { wifiAddress, isLocalPeer } from '../lib/wifi.mjs';

const wifi = { address: '192.168.123.132', netmask: '255.255.255.0' };
const entry = { ...wifi, internal: false, family: 'IPv4' };

test('Wi-Fi selection skips other adapters and unusable addresses', () => {
  const interfaces = {
    en0: [{ ...entry, address: '169.254.1.2' }, { ...entry, internal: true }],
    en2: [{ family: 'IPv6', address: 'fe80::1', internal: false }, entry],
    utun6: [entry],
    bridge0: [entry],
  };
  assert.deepEqual(wifiAddress({ en0: [entry] }), wifi);
  assert.deepEqual(wifiAddress(interfaces, 'en2'), wifi);
  for (const name of ['en0', 'en1', 'bridge0', 'utun6', null]) {
    assert.equal(wifiAddress(interfaces, name), null);
  }
  assert.equal(wifiAddress({ en0: [entry] }, null), null);
});

test('only valid hosts in the actual private subnet can connect', () => {
  assert.equal(isLocalPeer(wifi.address, wifi), true);
  assert.equal(isLocalPeer('192.168.123.17', wifi), true);
  for (const remote of [
    '192.168.122.17', '192.168.123.0', '192.168.123.255', '192.168.123.300',
    '192.168.123.01', '192.168.123.1:80', '::ffff:192.168.123.1', '::1',
    '127.0.0.1', '169.254.1.1', '100.64.1.2', '8.8.8.8', '10.1.2.3', null, [wifi.address],
  ]) {
    assert.equal(isLocalPeer(remote, wifi), false, String(remote));
  }
  assert.equal(isLocalPeer(wifi.address, null), false);
});

test('netmasks support the three RFC 1918 ranges and non-octet boundaries', () => {
  for (const [address, netmask, allowed, denied] of [
    ['10.0.0.1', '255.0.0.0', '10.255.255.254', '11.0.0.1'],
    ['172.16.0.1', '255.240.0.0', '172.31.255.254', '172.32.0.1'],
    ['192.168.1.2', '255.255.0.0', '192.168.2.3', '192.169.1.2'],
    ['10.10.10.132', '255.255.255.128', '10.10.10.129', '10.10.10.127'],
  ]) {
    const local = wifiAddress({ en0: [{ ...entry, address, netmask }] });
    assert.deepEqual(local, { address, netmask });
    assert.equal(isLocalPeer(allowed, local), true);
    assert.equal(isLocalPeer(denied, local), false);
  }
});

test('invalid adapter details fail closed for both binds and client checks', () => {
  for (const invalid of [
    ...['0.0.0.0', '127.0.0.1', '169.254.1.2', '172.15.3.4', '172.32.0.1',
      '192.168.123.0', '192.168.123.255', '100.89.2.1', '8.8.8.8'].map(address => ({ address })),
    ...['0.0.0.0', '255.0.0.0', '255.255.0.255', '255.255.255.254', '255.255.255.255',
      'not-an-ip', null].map(netmask => ({ netmask })),
  ]) {
    const local = { ...entry, ...invalid };
    assert.equal(wifiAddress({ en0: [local] }), null);
    assert.equal(isLocalPeer(local.address, local), false);
  }
});
