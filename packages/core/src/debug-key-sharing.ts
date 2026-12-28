import { createHash } from 'node:crypto';

type Field = string | number | boolean | undefined;

/** Whether `PENGY_DEBUG_BYOK=true` asks for a log of how lent keys and chosen models come and go. Off by default. */
export function isKeySharingDebugOn(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.PENGY_DEBUG_BYOK === 'true';
}

/** Something that names a session without being usable as it: the first characters of its hash. */
export function shortId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

/**
 * One log line about lending a key or choosing a model. Only ever pass names, counts and short ids: never a key, a token, a header or
 * a message. Does nothing unless `PENGY_DEBUG_BYOK=true`.
 */
export function debugKeySharing(message: string, fields: Record<string, Field> = {}): void {
  if (!isKeySharingDebugOn()) {
    return;
  }

  console.log(`[key-sharing] ${message} ${JSON.stringify(fields)}`);
}
