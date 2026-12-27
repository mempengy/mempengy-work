import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuthenticationError, ModuleConfigError } from '@mempengy/hub-sdk/errors';
import type { AuthCallbackRequest, AuthResult, Authenticator, AuthenticatorContext, AuthSession } from '@mempengy/hub-sdk/authenticator';
import type { Json } from '@mempengy/hub-sdk/json';

/** The contract version this module was written for. */
export const apiVersion = 1;

export interface OAuth2Options {
  authorizationUrl: string;
  tokenUrl: string;
  /** Where the identity is read from, with the access token. A plain OAuth 2.0 provider has no ID token to verify. */
  userInfoUrl: string;
  clientId: string;
  /** Use `{ env: NAME }` in the file. */
  clientSecret?: string;
  scopes?: string[];
  /** Which user info field is the stable user ID. Default `sub`, then `id`. Never an email or a name, which can change hands. */
  subjectClaim?: string;
  nameClaim?: string;
  emailClaim?: string;
  /** Where the groups are in the user info document. Dots reach into objects. Default `groups`. */
  groupsClaim?: string;
  /** Extra headers for the user info request, for providers that insist on them. */
  userInfoHeaders?: Record<string, string>;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
}

interface LoginState {
  state: string;
  verifier: string;
}

interface SessionState {
  refreshToken?: string;
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function isSecureAddress(address: string): boolean {
  const url = new URL(address);

  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname));
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  let current: unknown = source;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      return undefined;
    }

    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

function toGroups(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }

  return typeof value === 'string' ? [value] : [];
}

function unavailable(cause?: unknown): AuthenticationError {
  return new AuthenticationError('unavailable', 'The identity provider could not be reached', { cause });
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function validateOptions(options: OAuth2Options): void {
  const required = ['authorizationUrl', 'tokenUrl', 'userInfoUrl', 'clientId'] as const;
  if (!options || required.some((name) => typeof options[name] !== 'string' || options[name] === '')) {
    throw new ModuleConfigError(`The OAuth 2.0 authenticator needs ${required.map((name) => `\`${name}\``).join(', ')}`);
  }

  for (const name of ['authorizationUrl', 'tokenUrl', 'userInfoUrl'] as const) {
    try {
      if (!isSecureAddress(options[name])) {
        throw new Error('insecure');
      }
    } catch {
      throw new ModuleConfigError(`\`${name}\` must be an https address`);
    }
  }
}

/** Plain OAuth 2.0 sign-in: authorization code with PKCE, identity from the user info endpoint. */
class OAuth2Authenticator implements Authenticator {
  readonly apiVersion = 1 as const;
  readonly kind = 'redirect' as const;
  private readonly scopes: string[];

  constructor(
    private readonly options: OAuth2Options,
    private readonly context: AuthenticatorContext
  ) {
    validateOptions(options);
    this.scopes = options.scopes ?? [];
  }

  private async callTokenEndpoint(form: Record<string, string>): Promise<TokenResponse & { status: number }> {
    const { clientId, clientSecret } = this.options;
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (clientSecret) {
      headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
    }

    let response: Response;
    try {
      response = await this.context.fetch(this.options.tokenUrl, { method: 'POST', headers, body: new URLSearchParams({ ...form, client_id: clientId }) });
    } catch (error) {
      throw unavailable(error);
    }

    const parsed = (await response.json().catch(() => ({}))) as TokenResponse;

    return { ...parsed, status: response.status };
  }

  private async readUserInfo(accessToken: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.context.fetch(this.options.userInfoUrl, {
        headers: { accept: 'application/json', ...this.options.userInfoHeaders, authorization: `Bearer ${accessToken}` }
      });
    } catch (error) {
      throw unavailable(error);
    }

    if (response.status >= 500) {
      throw unavailable();
    }

    const document = response.ok ? await response.json().catch(() => undefined) : undefined;
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
      throw new AuthenticationError('invalid', 'User info was not accepted');
    }

    return document as Record<string, unknown>;
  }

  private async toResult(tokens: TokenResponse): Promise<AuthResult> {
    if (!tokens.access_token) {
      throw new AuthenticationError('invalid', 'No access token');
    }

    const claims = await this.readUserInfo(tokens.access_token);
    const rawSubject = readPath(claims, this.options.subjectClaim ?? 'sub') ?? (this.options.subjectClaim ? undefined : claims.id);
    if ((typeof rawSubject !== 'string' && typeof rawSubject !== 'number') || String(rawSubject) === '') {
      throw new AuthenticationError('invalid', 'User info has no subject');
    }

    const sessionState: SessionState = { refreshToken: tokens.refresh_token };

    return {
      subject: String(rawSubject),
      name: text(readPath(claims, this.options.nameClaim ?? 'name')),
      email: text(readPath(claims, this.options.emailClaim ?? 'email')),
      groups: toGroups(readPath(claims, this.options.groupsClaim ?? 'groups')),
      claims,
      sessionState: sessionState as Json,
      credentials: { accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
      // With no refresh token the session cannot outlive the access token.
      ...(tokens.refresh_token || typeof tokens.expires_in !== 'number' ? {} : { expiresAt: Date.now() + tokens.expires_in * 1000 })
    };
  }

  async begin(request: { loginHint?: string }): Promise<{ redirectUrl: string; state: Json }> {
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const target = new URL(this.options.authorizationUrl);
    target.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.options.clientId,
      redirect_uri: this.context.callbackUrl,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(this.scopes.length > 0 ? { scope: this.scopes.join(' ') } : {}),
      ...(request.loginHint ? { login_hint: request.loginHint } : {})
    }).toString();

    return { redirectUrl: target.href, state: { state, verifier } satisfies LoginState };
  }

  async complete(request: AuthCallbackRequest, saved: Json): Promise<AuthResult> {
    const login = saved as unknown as LoginState;
    const params = request.method === 'POST' ? request.form : request.query;
    if (typeof params.state !== 'string' || !safeEqual(params.state, login.state)) {
      throw new AuthenticationError('invalid', 'State mismatch');
    }

    if (params.error) {
      throw new AuthenticationError(params.error === 'access_denied' ? 'denied' : 'invalid', 'Provider returned an error');
    }

    if (!params.code) {
      throw new AuthenticationError('invalid', 'No code');
    }

    const tokens = await this.callTokenEndpoint({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: this.context.callbackUrl,
      code_verifier: login.verifier
    });
    if (tokens.status >= 500) {
      throw unavailable();
    }

    if (tokens.status >= 400 || tokens.error) {
      throw new AuthenticationError('invalid', 'Code was not accepted');
    }

    return this.toResult(tokens);
  }

  async refresh(session: AuthSession): Promise<AuthResult | null> {
    const previous = (session.sessionState ?? {}) as SessionState;
    if (!previous.refreshToken) {
      return null;
    }

    const tokens = await this.callTokenEndpoint({ grant_type: 'refresh_token', refresh_token: previous.refreshToken });
    if (tokens.status >= 500) {
      throw unavailable();
    }

    if (tokens.status >= 400 || tokens.error) {
      return null; // The provider no longer honours the session.
    }

    const result = await this.toResult({ ...tokens, refresh_token: tokens.refresh_token ?? previous.refreshToken });

    return result.subject === session.subject ? result : null;
  }
}

export function createOAuth2Authenticator(options: OAuth2Options, context: AuthenticatorContext): Authenticator {
  return new OAuth2Authenticator(options, context);
}

export default createOAuth2Authenticator;
