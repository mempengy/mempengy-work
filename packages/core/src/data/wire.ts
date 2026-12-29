// What crosses between a client and a dispatcher: JSON, with bytes carried as base64. Anything that JSON would quietly change (a Map,
// a Date, a class instance, a function, a number that is not finite) is refused, so a value that works in one process cannot turn into
// a different one over a network.

/** The version of this interface. A dispatcher refuses a request of a version it does not know. */
export const DATA_INTERFACE_VERSION = 1;

const BYTES_KEY = '$bytes';

export interface DataRequest {
  version: number;
  operation: string;
  args: unknown;
  /** Unique to a write, so that sending it again can be told from doing it again. */
  writeId?: string;
  /** The run lease the caller works under, so a write is refused once the run was taken over. */
  lease?: { threadId: string; epoch: number };
}

export interface WireError {
  name: string;
  message: string;
  details?: Record<string, unknown>;
}

export type DataResponse = { isOk: true; value?: unknown } | { isOk: false; error: WireError };

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === null || prototype === Object.prototype;
};

function toWire(value: unknown, path: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Not a finite number at ${path}`);
    }

    return value;
  }

  if (value instanceof Uint8Array) {
    return { [BYTES_KEY]: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  }

  if (Array.isArray(value)) {
    return value.map((item, i) => toWire(item, `${path}[${i}]`));
  }

  if (typeof value === 'object' && isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) {
        // A key of the caller's own that starts with `$` is escaped, so it cannot be read as bytes.
        result[key.startsWith('$') ? `$${key}` : key] = toWire(item, `${path}.${key}`);
      }
    }

    return result;
  }

  throw new TypeError(`A value that cannot cross a network at ${path}: ${Object.prototype.toString.call(value)}`);
}

function fromWire(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(fromWire);
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0][0] === BYTES_KEY && typeof entries[0][1] === 'string') {
    return new Uint8Array(Buffer.from(entries[0][1], 'base64'));
  }

  return Object.fromEntries(entries.map(([key, item]) => [key.startsWith('$$') ? key.slice(1) : key, fromWire(item)]));
}

/** One value inside a larger message, such as an argument of a window call. `undefined`, which JSON has no word for, becomes `null`. */
export const encodeValue = (value: unknown): unknown => (value === undefined ? null : toWire(value, 'value'));

export const decodeValue = (value: unknown): unknown => (value === undefined ? undefined : fromWire(value));

export const encodeMessage = (message: DataRequest | DataResponse): string => JSON.stringify(toWire(message, 'message'));

export const decodeMessage = (text: string): unknown => fromWire(JSON.parse(text));
