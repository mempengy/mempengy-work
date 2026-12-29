// Which addresses the control plane may connect to for a user. A name is looked up first and the connection is made to an address that
// was checked, so a name that answers differently the second time gains nothing.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ContainerRefusal } from './refusal';

const internal = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  // Carrier-grade NAT.
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  internal.addSubnet(network, prefix, 'ipv4');
}

// An IPv4 address written as IPv6 (`::ffff:…`) is checked against the IPv4 rules by `BlockList` itself. The translation and tunnel
// prefixes carry an IPv4 address too, so all of each is refused.
for (const [network, prefix] of [
  ['::', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  internal.addSubnet(network, prefix, 'ipv6');
}

export function isInternalAddress(address: string): boolean {
  // A zone (`fe80::1%eth0`) says which link, not which address.
  const bare = address.split('%')[0];
  const family = isIP(bare);

  // What cannot be read is not let through.
  return !family || internal.check(bare, family === 6 ? 'ipv6' : 'ipv4');
}

export type Resolve = (hostname: string) => Promise<string[]>;

const resolveByDns: Resolve = async (hostname) => {
  const entries = await lookup(hostname, { all: true, verbatim: true });

  return entries.map((entry) => entry.address);
};

export interface AddressPolicy {
  /** Hosts, or `host:port`, that the operator allows although they are internal (`PENGY_ALLOWED_INTERNAL_HOSTS`). */
  allowedInternalHosts: readonly string[];
  resolve?: Resolve;
}

export const readAllowedInternalHosts = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

const unbracketed = (hostname: string) => hostname.replace(/^\[|\]$/g, '');

function isAllowedHost(target: URL, allowed: readonly string[]): boolean {
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  const hostname = target.hostname.toLowerCase();

  return [hostname, unbracketed(hostname), `${hostname}:${port}`].some((name) => allowed.includes(name));
}

/**
 * Looks the target's host up and refuses it when any of its addresses is internal, unless the operator allows the host. Returns the
 * `lookup` for the connection, which answers with the addresses that were checked and no others.
 */
export async function checkTarget(target: URL, { allowedInternalHosts, resolve = resolveByDns }: AddressPolicy): Promise<LookupFunction> {
  const hostname = unbracketed(target.hostname).toLowerCase();
  const addresses = isIP(hostname) ? [hostname] : await resolve(hostname).catch(() => []);
  if (!addresses.length) {
    throw new ContainerRefusal('unavailable', `${hostname} could not be looked up.`);
  }

  if (!isAllowedHost(target, allowedInternalHosts) && addresses.some(isInternalAddress)) {
    throw new ContainerRefusal('not_allowed', `${hostname} is an internal address, which this server does not let containers reach.`);
  }

  const checked = addresses.map((address) => ({ address, family: isIP(address) }));

  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, checked);
    } else {
      callback(null, checked[0].address, checked[0].family);
    }
  };
}
