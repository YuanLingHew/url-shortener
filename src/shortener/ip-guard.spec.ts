import { isPrivateIp } from './ip-guard.js';

describe('isPrivateIp', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['10.0.0.1', 'RFC 1918'],
    ['172.31.255.255', 'RFC 1918, end of 172.16/12'],
    ['169.254.169.254', 'cloud metadata'],
    ['100.64.0.1', 'CGNAT'],
    ['::1', 'IPv6 loopback'],
    ['fd12:3456:789a::1', 'IPv6 ULA'],
    ['fe80::1', 'IPv6 link-local'],
    ['::ffff:127.0.0.1', 'IPv4-mapped'],
    ['not-an-ip', 'invalid input fails closed'],
  ])('%s is private (%s)', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    ['93.184.216.34', 'public IPv4'],
    ['172.32.0.0', 'just above 172.16/12'],
    ['2606:4700:4700::1111', 'public IPv6'],
    ['::ffff:8.8.8.8', 'IPv4-mapped public'],
  ])('%s is public (%s)', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});
