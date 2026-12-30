// Takes the messages out of a serialized checkpoint or write and puts them back, so that each message is kept and sent once.
import { createHash } from 'node:crypto';
import type { StoredMessage } from '../../data/checkpoint-types';

/** Stands where a message was. No message looks like this. */
const REFERENCE = '$pengyMessage';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isSerializedMessage = (value: unknown) => isRecord(value) && value.lc === 1 && Array.isArray(value.id) && value.id[1] === 'messages';

type Swap = (message: unknown) => unknown;

/** A list of messages, however the channel wraps it: a plain list, a delta channel's snapshot, or an overwrite of the whole channel. */
function swapList(value: unknown, swap: Swap): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => (isRecord(entry) ? swap(entry) : entry));
  }

  if (isRecord(value) && value.type === 'delta_snapshot') {
    return { ...value, value: swapList(value.value, swap) };
  }

  if (isRecord(value) && Array.isArray(value.__overwrite__)) {
    return { ...value, __overwrite__: swapList(value.__overwrite__, swap) };
  }

  return isSerializedMessage(value) || (isRecord(value) && REFERENCE in value) ? swap(value) : value;
}

/** The input of a run: an object with the messages it starts with. */
const swapInput = (value: unknown, swap: Swap) => (isRecord(value) && 'messages' in value ? { ...value, messages: swapList(value.messages, swap) } : value);

function swapCheckpoint(value: unknown, swap: Swap): unknown {
  if (!isRecord(value) || !isRecord(value.channel_values)) {
    return value;
  }

  const channels = { ...value.channel_values };
  if (channels.messages !== undefined) {
    channels.messages = swapList(channels.messages, swap);
  }

  if (channels.__start__ !== undefined) {
    channels.__start__ = swapInput(channels.__start__, swap);
  }

  return { ...value, channel_values: channels };
}

const WRITTEN: Partial<Record<string, (value: unknown, swap: Swap) => unknown>> = { messages: swapList, __start__: swapInput };

const parse = (bytes: Uint8Array): unknown => JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString());
const serialize = (value: unknown) => new Uint8Array(Buffer.from(JSON.stringify(value)));

export interface Split {
  bytes: Uint8Array;
  holds: string[];
  messages: StoredMessage[];
}

function split(bytes: Uint8Array, walk: (value: unknown, swap: Swap) => unknown): Split {
  const holds: string[] = [];
  const messages = new Map<string, Uint8Array>();
  const value = walk(parse(bytes), (message) => {
    const serialized = serialize(message);
    const hash = createHash('sha256').update(serialized).digest('base64url').slice(0, 27);
    holds.push(hash);
    messages.set(hash, serialized);

    return { [REFERENCE]: hash };
  });

  return {
    bytes: holds.length ? serialize(value) : bytes,
    holds: [...new Set(holds)],
    messages: [...messages].map(([hash, message]) => ({ hash, message }))
  };
}

export const splitCheckpoint = (bytes: Uint8Array): Split => split(bytes, swapCheckpoint);

export function splitWrite(channel: string, bytes: Uint8Array): Split {
  const walk = WRITTEN[channel];

  return walk ? split(bytes, walk) : { bytes, holds: [], messages: [] };
}

function join(bytes: Uint8Array, walk: (value: unknown, swap: Swap) => unknown, messages: ReadonlyMap<string, Uint8Array>): Uint8Array {
  return serialize(
    walk(parse(bytes), (entry) => {
      if (!isRecord(entry) || typeof entry[REFERENCE] !== 'string') {
        return entry;
      }

      const message = messages.get(entry[REFERENCE]);
      if (!message) {
        throw new Error('A message of this conversation is missing from its saved state.');
      }

      return parse(message);
    })
  );
}

/** The row as it was before its messages were taken out. A row that holds none is given back as it is. */
export const joinCheckpoint = (bytes: Uint8Array, holds: string[] | null, messages: ReadonlyMap<string, Uint8Array>): Uint8Array =>
  holds?.length ? join(bytes, swapCheckpoint, messages) : bytes;

export function joinWrite(channel: string, bytes: Uint8Array, holds: string[] | null, messages: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const walk = WRITTEN[channel];

  return walk && holds?.length ? join(bytes, walk, messages) : bytes;
}
