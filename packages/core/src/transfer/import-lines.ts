import { closeSync, openSync, readSync } from 'node:fs';

/** The non-empty lines of a file, read a piece at a time. */
export function* linesOf(file: string): Generator<string> {
  const fd = openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  let rest: Buffer = Buffer.alloc(0);
  try {
    for (;;) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (!bytesRead) {
        break;
      }

      const chunk = Buffer.concat([rest, buf.subarray(0, bytesRead)]);
      const end = chunk.lastIndexOf(10) + 1;
      yield* completeLines(chunk.subarray(0, end));
      rest = chunk.subarray(end);
    }

    if (rest.length) {
      yield rest.toString('utf8');
    }
  } finally {
    closeSync(fd);
  }
}

/** The non-empty lines of bytes that end with a newline. */
function* completeLines(bytes: Buffer): Generator<string> {
  let start = 0;
  let i;
  while ((i = bytes.indexOf(10, start)) >= 0) {
    if (i > start) {
      yield bytes.toString('utf8', start, i);
    }

    start = i + 1;
  }
}
