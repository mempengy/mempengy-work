/**
 * What runs cost. The app knows no prices, so they come from a file you give, in dollars per million tokens:
 *
 *   { "anthropic:claude-sonnet-5-5": { "input": 1, "cachedInput": 0.1, "cacheWrite": 1.25, "output": 5 } }
 *
 * `cachedInput` and `cacheWrite` are charged as `input` when left out.
 */
import { readFileSync } from 'node:fs';
import type { ModelUsage } from './meter';

export interface Price {
  input: number;
  output: number;
  cachedInput?: number;
  cacheWrite?: number;
}

export type Prices = Record<string, Price>;

export function readPrices(file: string): Prices {
  const prices = JSON.parse(readFileSync(file, 'utf8')) as Prices;
  for (const [id, price] of Object.entries(prices)) {
    if (typeof price?.input !== 'number' || typeof price.output !== 'number') {
      throw new Error(`${file}: "${id}" needs numbers for "input" and "output".`);
    }
  }

  return prices;
}

/** Dollars for what these models used, or undefined when one of them has no price: a partial sum would look cheap. */
export function costOf(usage: Record<string, ModelUsage>, prices: Prices): number | undefined {
  let dollars = 0;
  for (const [id, used] of Object.entries(usage)) {
    const price = prices[id];
    if (!price) {
      return undefined;
    }

    const uncached = Math.max(0, used.input - used.cached - used.cacheWrite);
    dollars +=
      (uncached * price.input +
        used.cached * (price.cachedInput ?? price.input) +
        used.cacheWrite * (price.cacheWrite ?? price.input) +
        used.output * price.output) /
      1_000_000;
  }

  return dollars;
}
