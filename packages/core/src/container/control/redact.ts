// Keeps what was put on a request from coming back in its answer: a service may quote a key in an error, or echo headers. A secret is
// overwritten with as many asterisks, so lengths stay as announced, also when it arrives in two pieces.
import { Transform } from 'node:stream';

/** Shorter values are no secret worth the name, and would be found in ordinary text. */
const MIN_SECRET = 6;
/** A run of this many characters of a secret gives part of it away. */
const PART = 8;
const MASK = 0x2a;

/** The password inside a `Basic` header: a service may quote it as it was before it was encoded. */
function passwordOf(value: string): string[] {
  const encoded = /^Basic (.+)$/i.exec(value)?.[1];
  if (!encoded) {
    return [];
  }

  const pair = Buffer.from(encoded, 'base64').toString();

  return [pair.slice(pair.indexOf(':') + 1)];
}

export class Redactor {
  private readonly secrets: Buffer[];

  constructor(values: Iterable<string>) {
    const forms = [...values].flatMap((value) => [value, value.replace(/^(Bearer|Basic|Token) /i, ''), ...passwordOf(value)]);
    this.secrets = [...new Set(forms.flatMap((value) => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]))]
      .filter((value) => value.length >= MIN_SECRET)
      .map((value) => Buffer.from(value));
  }

  get isEmpty(): boolean {
    return !this.secrets.length;
  }

  text(value: string): string {
    const bytes = Buffer.from(value);
    this.mask(bytes);

    return bytes.toString();
  }

  /** Masks whole secrets and any long enough part of one, for an answer that is short and held whole, such as an error. */
  parts(body: Buffer): Buffer {
    const found = new Uint8Array(body.length);
    for (const secret of this.secrets) {
      const length = Math.min(PART, secret.length);
      for (let start = 0; start + length <= secret.length; start++) {
        const part = secret.subarray(start, start + length);
        for (let at = body.indexOf(part); at >= 0; at = body.indexOf(part, at + 1)) {
          found.fill(1, at, at + length);
        }
      }
    }

    return Buffer.from(body.map((byte, i) => (found[i] ? MASK : byte)));
  }

  /** For an answer that streams: pieces pass as they come, and only an end that could be the start of a secret waits for the next. */
  stream(): Transform {
    let held = Buffer.alloc(0);

    return new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        const bytes = Buffer.concat([held, chunk]);
        this.mask(bytes);
        const kept = this.startedSecret(bytes);
        held = bytes.subarray(bytes.length - kept);
        callback(null, bytes.subarray(0, bytes.length - kept));
      },
      flush: (callback) => callback(null, held)
    });
  }

  private mask(bytes: Buffer): void {
    for (const secret of this.secrets) {
      for (let at = bytes.indexOf(secret); at >= 0; at = bytes.indexOf(secret, at + secret.length)) {
        bytes.fill(MASK, at, at + secret.length);
      }
    }
  }

  /** How many bytes at the end are the beginning of a secret. */
  private startedSecret(bytes: Buffer): number {
    let longest = 0;
    for (const secret of this.secrets) {
      for (let at = bytes.indexOf(secret[0], Math.max(0, bytes.length - secret.length + 1)); at >= 0; at = bytes.indexOf(secret[0], at + 1)) {
        if (secret.compare(bytes, at, bytes.length, 0, bytes.length - at) === 0) {
          longest = Math.max(longest, bytes.length - at);
          break;
        }
      }
    }

    return longest;
  }
}
