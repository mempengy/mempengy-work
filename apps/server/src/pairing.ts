import { createHash, randomBytes } from 'node:crypto';

/** Short-lived, single-use codes are local to this server process. */
export class PairingCodes {
  private readonly codes = new Map<string, { expiresAt: number; challenge?: string }>();

  constructor(private readonly now: () => number = Date.now) {}

  create(challenge?: string): string {
    const now = this.now();
    for (const [code, { expiresAt }] of this.codes) {
      if (expiresAt <= now) {
        this.codes.delete(code);
      }
    }

    if (this.codes.size >= 100) {
      throw new Error('Too many pending pairing requests');
    }

    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, { expiresAt: now + 60_000, challenge });

    return code;
  }

  consume(code: string, verifier?: string, requireChallenge = false): boolean {
    const entry = this.codes.get(code);
    this.codes.delete(code);

    if (!entry || entry.expiresAt <= this.now() || (requireChallenge && !entry.challenge)) {
      return false;
    }

    return !entry.challenge || (!!verifier && createHash('sha256').update(verifier).digest('base64url') === entry.challenge);
  }
}
