// Which addresses the control plane may connect to for a user. A name is looked up first and the connection is made to the address that
// was checked, so a name that answers differently the second time gains nothing.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ContainerRefusal } from './refusal';

const internal = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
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
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  internal.addSubnet(network, prefix, 'ipv6');
}

export const isInternalAddress = (address: string): boolean => internal.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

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

/**
 * Looks the target's host up and refuses an internal address unless the operator allows the host. Returns the `lookup` for the
 * connection, which answers with the address that was checked.
 */
export async function checkTarget(target: URL, { allowedInternalHosts, resolve = resolveByDns }: AddressPolicy): Promise<LookupFunction> {
  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const addresses = isIP(hostname) ? [hostname] : await resolve(hostname).catch(() => []);
  if (!addresses.length) {
    throw new ContainerRefusal('unavailable', `${hostname} could not be looked up.`);
  }

  const isAllowed = allowedInternalHosts.includes(hostname) || allowedInternalHosts.includes(target.host.toLowerCase());
  if (!isAllowed && addresses.some(isInternalAddress)) {
    throw new ContainerRefusal('not_allowed', `${hostname} is an internal address, which this server does not let containers reach.`);
  }

  const address = addresses[0];
  const family = isIP(address);

  return (_hostname, options, callback) => {
    const answer = callback as (error: Error | null, found: unknown, family?: number) => void;
    if (options.all) {
      answer(null, [{ address, family }]);
    } else {
      answer(null, address, family);
    }
  };
}
