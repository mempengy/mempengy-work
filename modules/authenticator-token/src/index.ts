import { timingSafeEqual } from 'node:crypto';
import { AuthenticationError, ModuleConfigError } from '@mempengy/hub-sdk/errors';
import type { Authenticator } from '@mempengy/hub-sdk/authenticator';

/** The contract version this module was written for. */
export const apiVersion = 1;

export interface TokenAuthenticatorOptions {
  /** The shared token. Use `{ env: NAME }` so it stays out of the file. */
  token: string;
  /** Who the token signs in as. Default `admin`. */
  subject?: string;
  /** Display name for this account. Defaults to the subject. */
  name?: string;
  /** Groups to give that user, for example the one the Hub maps to the administrator role. */
  groups?: string[];
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

/** One shared token, one user. Suits a lab or a first trial; use a real identity provider for several people. */
export function createTokenAuthenticator(options: TokenAuthenticatorOptions): Authenticator {
  if (!options || typeof options.token !== 'string' || options.token.length < 16) {
    throw new ModuleConfigError('The token authenticator needs a `token` of at least 16 characters');
  }

  const groups = options.groups ?? [];
  if (!Array.isArray(groups) || groups.some((group) => typeof group !== 'string')) {
    throw new ModuleConfigError('`groups` must be a list of strings');
  }

  if (options.name !== undefined && (typeof options.name !== 'string' || !options.name.trim())) {
    throw new ModuleConfigError('`name` must be a non-empty string');
  }

  const subject = options.subject ?? 'admin';

  return {
    apiVersion: 1,
    kind: 'credentials',
    fields: [{ name: 'token', label: 'Access token', secret: true }],
    async verify(credentials) {
      if (typeof credentials.token !== 'string' || !safeEqual(credentials.token, options.token)) {
        throw new AuthenticationError('invalid', 'Invalid token');
      }

      return { subject, name: options.name ?? subject, groups: [...groups], claims: { sub: subject } };
    }
  };
}

export default createTokenAuthenticator;
