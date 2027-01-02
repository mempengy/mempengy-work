import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/** Derives a deterministic 32-byte Hub session encryption key from `PENGY_SECRET_KEY` when `PENGY_SESSION_KEY` is omitted. */
export function deriveSessionKey(secretKey: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secretKey, '', 'mempengy-session-v1', 32));
}

/** Encrypts small JSON values with AES-256-GCM, so session secrets such as refresh tokens never sit in a store in the clear. */
export class SecretBox {
  private readonly key: Buffer;

  /** `secret` may be any string; it is hashed to a 256-bit key. */
  constructor(secret: string | Buffer) {
    this.key = createHash('sha256').update(secret).digest();
  }

  static random(): SecretBox {
    return new SecretBox(randomBytes(32));
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);

    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  /** Returns undefined when the value was altered or sealed with another key. */
  open<Value = unknown>(sealed: string): Value | undefined {
    try {
      const raw = Buffer.from(sealed, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);

      return JSON.parse(body.toString('utf8')) as Value;
    } catch {
      return undefined;
    }
  }
}
