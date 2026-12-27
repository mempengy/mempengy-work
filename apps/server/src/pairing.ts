import { createHash, randomBytes } from 'node:crypto';
import { InMemoryPairingStore, type PairingEntry, type PairingStore } from './state/pairing-store';

const CODE_LIFETIME_MS = 60_000;
const MAX_PENDING_CODES = 100;

/** Short-lived, single-use pairing codes. They live in a `PairingStore`, so a shared store lets any replica exchange them. */
export class PairingCodes {
  constructor(
    private readonly now: () => number = Date.now,
    private readonly store: PairingStore = new InMemoryPairingStore()
  ) {}

  async create(challenge?: string, sessionId?: string): Promise<string> {
    const now = this.now();
    const code = randomBytes(32).toString('base64url');
    const isStored = await this.store.add(code, { expiresAt: now + CODE_LIFETIME_MS, challenge, sessionId }, { now, limit: MAX_PENDING_CODES });
    if (!isStored) {
      throw new Error('Too many pending pairing requests');
    }

    return code;
  }

  /** Takes the code once. Returns what it was made for, or undefined when it is unknown, expired, or the verifier does not match. */
  async redeem(code: string, verifier?: string, requireChallenge = false): Promise<PairingEntry | undefined> {
    const entry = await this.store.take(code);

    if (!entry || entry.expiresAt <= this.now() || (requireChallenge && !entry.challenge)) {
      return undefined;
    }

    const isVerified = !entry.challenge || (!!verifier && createHash('sha256').update(verifier).digest('base64url') === entry.challenge);

    return isVerified ? entry : undefined;
  }

  async consume(code: string, verifier?: string, requireChallenge = false): Promise<boolean> {
    return (await this.redeem(code, verifier, requireChallenge)) !== undefined;
  }
}
