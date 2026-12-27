import { randomBytes } from 'node:crypto';

/** Short-lived, single-use codes are local to this server process. */
export class PairingCodes {
  private readonly codes = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  create(): string {
    const now = this.now();
    for (const [code, expiresAt] of this.codes) {
      if (expiresAt <= now) {
        this.codes.delete(code);
      }
    }

    if (this.codes.size >= 100) {
      throw new Error('Too many pending pairing requests');
    }

    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, now + 60_000);

    return code;
  }

  consume(code: string): boolean {
    const expiresAt = this.codes.get(code);
    this.codes.delete(code);

    return expiresAt !== undefined && expiresAt > this.now();
  }
}
