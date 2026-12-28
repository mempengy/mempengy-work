import type { IncomingMessage } from 'node:http';

/** The most of a push request that is read to find what it changes: its commands come before the pack, and are short. */
const MAX_COMMAND_BYTES = 64 * 1024;
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The refs a push request changes, read from its first lines (`<old> <new> <ref>`, NUL and capabilities after the first, ended by `0000`). */
export function parsePushCommands(body: Buffer): { refs: string[]; isComplete: boolean } {
  const refs: string[] = [];
  let at = 0;
  while (at + 4 <= body.length) {
    const length = Number.parseInt(body.subarray(at, at + 4).toString('latin1'), 16);
    if (!Number.isInteger(length) || length < 0 || length === 1 || length === 2 || length === 3) {
      return { refs, isComplete: true };
    }

    if (length === 0) {
      return { refs, isComplete: true };
    }

    if (at + length > body.length) {
      return { refs, isComplete: false };
    }

    const [command] = body
      .subarray(at + 4, at + length)
      .toString('utf8')
      .replace(/\n$/, '')
      .split('\0');
    const [oldId, newId, ...name] = command.split(' ');
    if (OBJECT_ID.test(oldId ?? '') && OBJECT_ID.test(newId ?? '') && name.length) {
      refs.push(name.join(' '));
    }

    at += length;
  }

  return { refs, isComplete: false };
}

/** Why a push may not go on, or null: every ref it changes is a branch under the prefix. */
export function pushRefusal(refs: string[], prefix: string): string | null {
  if (!refs.length) {
    return `Pushes here may only change branches named ${prefix}…, and this one names none.`;
  }

  const refused = refs.filter((ref) => !ref.startsWith(`refs/heads/${prefix}`) || ref.includes('..') || ref.endsWith('/'));

  return refused.length ? `Pushes here may only change branches named ${prefix}…: ${refused.slice(0, 3).join(', ')} is not one.` : null;
}

/** Reads the start of a push request, enough to know its commands, and holds the request back. The bytes read are returned to be sent on first. */
export function readPushCommands(incoming: IncomingMessage): Promise<{ buffered: Buffer; refs: string[]; isComplete: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = () => {
      incoming.off('data', onData);
      incoming.off('end', finish);
      incoming.off('error', reject);
      incoming.pause();
      const buffered = Buffer.concat(chunks);
      resolve({ buffered, ...parsePushCommands(buffered) });
    };

    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (parsePushCommands(Buffer.concat(chunks)).isComplete || size > MAX_COMMAND_BYTES) {
        finish();
      }
    };

    incoming.on('data', onData);
    incoming.on('end', finish);
    incoming.on('error', reject);
  });
}
