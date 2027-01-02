import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';

/** 16 addresses: a container, the control plane, the outgoing proxy, and what the engine keeps for itself. */
const SUBNET_BITS = 28;
const SUBNET_SIZE = 2 ** (32 - SUBNET_BITS);

/** Room for 4,096 containers, and outside the ranges Docker gives its other networks. */
export const DEFAULT_NETWORK_RANGE = '10.213.0.0/16';

const toNumber = (address: string) => address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
const toAddress = (value: number) => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');

/** The addresses users' containers get their small networks from. */
export class SubnetRange {
  private readonly first: number;
  /** How many networks the range holds. */
  readonly count: number;

  constructor(readonly range: string) {
    const [address, prefix, ...rest] = range.split('/');
    const bits = /^\d{1,2}$/.test(prefix ?? '') ? Number(prefix) : NaN;
    if (rest.length || !isIPv4(address) || !(bits >= 8 && bits <= SUBNET_BITS)) {
      throw new Error(`"${range}" is not a range of IPv4 addresses such as ${DEFAULT_NETWORK_RANGE}, from /8 to /${SUBNET_BITS}.`);
    }

    const size = 2 ** (32 - bits);
    this.first = toNumber(address);
    this.count = size / SUBNET_SIZE;
    if (this.first % size) {
      throw new Error(`"${range}" does not begin where a /${bits} does: ${toAddress(this.first - (this.first % size))}/${bits} is meant?`);
    }
  }

  /** Every network of the range once, beginning at a place of `name`'s own, so that two containers seldom try the same one. */
  *candidates(name: string): Generator<string> {
    const start = createHash('sha256').update(name).digest().readUInt32BE() % this.count;
    for (let i = 0; i < this.count; i++) {
      yield `${toAddress(this.first + ((start + i) % this.count) * SUBNET_SIZE)}/${SUBNET_BITS}`;
    }
  }
}
