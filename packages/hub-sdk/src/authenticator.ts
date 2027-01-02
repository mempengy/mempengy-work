import type { ModuleContext } from './context.js';
import type { Json } from './json.js';

export interface AuthResult {
  /** Stable and unique within this authenticator. The server builds the user ID as `${authenticatorId}:${subject}`. */
  subject: string;
  /** Human-readable display name for the signed-in user, if known. */
  name?: string;
  email?: string;
  groups?: string[];
  /** Anything; the server's `attributes` map reads from here. */
  claims: Record<string, unknown>;
  /** For example a refresh token. Kept encrypted by the server and never sent to the browser or another module. */
  sessionState?: Json;
  /** Handed only to a model authorizer the administrator enabled for it. Kept encrypted by the server. */
  credentials?: { accessToken?: string; refreshToken?: string };
  expiresAt?: number;
}

export interface AuthCallbackRequest {
  method: 'GET' | 'POST';
  query: Record<string, string>;
  form: Record<string, string>;
  headers: Record<string, string>;
}

export interface AuthSession {
  subject: string;
  sessionState: Json;
}

export interface AuthField {
  name: string;
  label: string;
  secret?: boolean;
}

export interface Authenticator {
  readonly apiVersion: 1;
  readonly kind: 'redirect' | 'credentials';
  /** Credentials flows: the fields the server renders. A module never renders HTML. */
  readonly fields?: AuthField[];
  /** Redirect flows: where to send the browser. `state` is kept by the server, bound to this browser, single use. */
  begin?(request: { loginHint?: string }): Promise<{ redirectUrl: string; state: Json }>;
  /** Redirect flows: the browser came back. Returns a verified result or throws an `AuthenticationError`. */
  complete?(request: AuthCallbackRequest, state: Json): Promise<AuthResult>;
  /** Credentials flows: verify what the user typed. */
  verify?(credentials: Record<string, string>): Promise<AuthResult>;
  /** New claims for a live session. `null` ends the session. */
  refresh?(session: AuthSession): Promise<AuthResult | null>;
  /** Single logout. */
  logout?(session: AuthSession): Promise<{ redirectUrl?: string }>;
  /** A public document served at `/auth/<id>/metadata`, for example SAML service provider metadata. */
  metadata?(): { contentType: string; body: string };
}

/** Optional short-lived key-value store shared across control-plane replicas (e.g., for SAML replay protection). */
export interface SharedCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  delete(key: string): Promise<string | null>;
}

/** Authenticators additionally receive the callback URL the server allocated for them. */
export interface AuthenticatorContext extends ModuleContext {
  readonly callbackUrl: string;
  /** Present when the server has a shared store across replicas; omit or fall back to in-memory when absent. */
  readonly cache?: SharedCache;
}

export type AuthenticatorFactory = (options: unknown, context: AuthenticatorContext) => Authenticator | Promise<Authenticator>;
