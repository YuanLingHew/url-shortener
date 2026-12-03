import { BlockList, isIP } from 'node:net';

/**
 * Address ranges that are not publicly routable (DESIGN.md §5 step 2).
 * A Destination that resolves into any of them could be used to probe the internal network (SSRF).
 */
const PRIVATE_RANGES = new BlockList();

// IPv4
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network", incl. unspecified 0.0.0.0
  ['10.0.0.0', 8], // RFC 1918
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // RFC 1918
  ['192.168.0.0', 16], // RFC 1918
  ['224.0.0.0', 4], // multicast
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv4');
}

// IPv6. IPv4-mapped addresses (::ffff:127.0.0.1) need no rule: BlockList checks them against the IPv4 ranges
for (const [network, prefix] of [
  ['::', 127], // unspecified :: and loopback ::1
  ['fc00::', 7], // unique local (ULA)
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv6');
}

/**
 * Checks whether an IP address is private or internal: loopback, RFC 1918, link-local,
 * CGNAT, multicast, unspecified, IPv6 ULA, or an IPv4-mapped IPv6 form of any of these.
 * Anything that is not a valid IP address counts as private, so callers fail closed.
 *
 * @param ip an IPv4 or IPv6 address, without brackets
 * @returns true if the address must not be fetched
 */
export function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true;
  return PRIVATE_RANGES.check(ip, version === 4 ? 'ipv4' : 'ipv6');
}
