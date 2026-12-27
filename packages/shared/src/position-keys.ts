/**
 * Sortable string keys for the order of blocks. A key between two others can always be made, so an insert or a move writes one row.
 * Keys are compared as plain strings and use the digits and letters below, in that order.
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

const valueOf = (key: string, i: number): number => (i < key.length ? DIGITS.indexOf(key[i]) : 0);

/** A key that sorts after `before` and before `after`. Either may be null for the start or the end of the list. */
export function positionBetween(before: string | null, after: string | null): string {
  const low = before ?? '';
  if (after !== null && low >= after) {
    throw new Error(`There is no position between "${low}" and "${after}".`);
  }

  let key = '';
  for (let i = 0; ; i++) {
    const lowDigit = valueOf(low, i);
    const highDigit = after !== null && key === after.slice(0, i) ? valueOf(after, i) : BASE;
    if (highDigit - lowDigit > 1) {
      return key + DIGITS[(lowDigit + highDigit) >> 1];
    }

    key += DIGITS[lowDigit];
  }
}

/** `count` keys in order, after `before` and before `after`. */
export function positionsBetween(before: string | null, after: string | null, count: number): string[] {
  const keys: string[] = [];
  let previous = before;
  for (let i = 0; i < count; i++) {
    previous = positionBetween(previous, after);
    keys.push(previous);
  }

  return keys;
}
