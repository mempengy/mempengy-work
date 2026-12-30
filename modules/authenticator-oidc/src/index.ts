import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify, errors as joseErrors, type JWTPayload } from 'jose';
import { AuthenticationError, ModuleConfigError } from '@mempengy/hub-sdk/errors';
import type { AuthCallbackRequest, AuthResult, Authenticator, AuthenticatorContext } from '@mempengy/hub-sdk/authenticator';
import type { Json } from '@mempengy/hub-sdk/json';

/** The contract version this module was written for. */
export const apiVersion = 1;

export interface OidcOptions {
  /** The provider's issuer address, as in its discovery document. */
  issuer: string;
  clientId: string;
  /** Omit for a public client that relies on PKCE alone. Use `{ env: NAME }` in the file. */
  clientSecret?: string;
  scopes?: string[];
  /** Where the groups are in the ID token or user info. Dots reach into objects. Default `groups`. */
  groupsClaim?: string;
  /** Claim containing the display name. Dots reach into objects. Default `name`. */
  nameClaim?: string;
  /** Ask the user info endpoint for more claims. */
  useUserInfo?: boolean;
  /** Where to send the browser after the provider's own sign-out. */
  postLogoutRedirectUri?: string;
  /** Algorithms accepted for ID tokens. Default RS256, PS256 and ES256. Never `none` or a shared-secret algorithm. */
  algorithms?: string[];
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
}

interface TokenResponse {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
}

interface LoginState {
  state: string;
  nonce: string;
  verifier: string;
}

interface SessionState {
  refreshToken?: string;
  idToken?: string;
}

const ASYMMETRIC = new Set(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA']);
const CLOCK_TOLERANCE_SECONDS = 60;

function isSecureAddress(address: string): boolean {
  const url = new URL(address);

  return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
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

function validateOptions(options: OidcOptions): { issuer: string; algorithms: string[] } {
  if (!options || typeof options.issuer !== 'string' || typeof options.clientId !== 'string' || !options.clientId) {
    throw new ModuleConfigError('The OIDC authenticator needs `issuer` and `clientId`');
  }

  if (options.nameClaim !== undefined && (typeof options.nameClaim !== 'string' || !options.nameClaim.trim())) {
    throw new ModuleConfigError('`nameClaim` must be a non-empty claim path');
  }

  let issuer: string;
  try {
    issuer = new URL(options.issuer).href.replace(/\/$/, '');
    if (!isSecureAddress(issuer)) {
      throw new Error('insecure');
    }
  } catch {
    throw new ModuleConfigError('`issuer` must be an https address');
  }

  const algorithms = (options.algorithms ?? ['RS256', 'PS256', 'ES256']).filter((algorithm) => ASYMMETRIC.has(algorithm));
  if (algorithms.length === 0) {
    throw new ModuleConfigError('`algorithms` must include an asymmetric algorithm');
  }

  return { issuer, algorithms };
}

/** OpenID Connect sign-in with the authorization code flow and PKCE. */
class OidcAuthenticator implements Authenticator {
  readonly apiVersion = 1 as const;
  readonly kind = 'redirect' as const;
  private readonly issuer: string;
  private readonly algorithms: string[];
  private readonly scopes: string[];
  private readonly groupsClaim: string;
  private discovery: Promise<Discovery> | undefined;
  private keys: ReturnType<typeof createRemoteJWKSet> | undefined;

  constructor(
    private readonly options: OidcOptions,
    private readonly context: AuthenticatorContext
  ) {
    ({ issuer: this.issuer, algorithms: this.algorithms } = validateOptions(options));
    this.scopes = [...new Set(['openid', ...(options.scopes ?? ['profile', 'email'])])];
    this.groupsClaim = options.groupsClaim ?? 'groups';
  }

  private readDiscovery(): Promise<Discovery> {
    this.discovery ??= this.fetchDiscovery().catch((error: unknown) => {
      this.discovery = undefined;
      throw error instanceof AuthenticationError ? error : unavailable(error);
    });

    return this.discovery;
  }

  private async fetchDiscovery(): Promise<Discovery> {
    const response = await this.context.fetch(`${this.issuer}/.well-known/openid-configuration`);
    if (!response.ok) {
      throw unavailable();
    }

    const document = (await response.json()) as Discovery;
    // The document must describe the issuer it was fetched for, or a hostile host could name another provider.
    if (document.issuer?.replace(/\/$/, '') !== this.issuer) {
      throw new AuthenticationError('invalid', 'Issuer mismatch');
    }

    for (const address of [document.authorization_endpoint, document.token_endpoint, document.jwks_uri]) {
      if (typeof address !== 'string' || !isSecureAddress(address)) {
        throw new AuthenticationError('invalid', 'Insecure endpoint');
      }
    }

    return document;
  }

  private async callTokenEndpoint(found: Discovery, form: Record<string, string>): Promise<TokenResponse & { status: number }> {
    const { clientId, clientSecret } = this.options;
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (clientSecret) {
      headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
    }

    let response: Response;
    try {
      response = await this.context.fetch(found.token_endpoint, { method: 'POST', headers, body: new URLSearchParams({ ...form, client_id: clientId }) });
    } catch (error) {
      throw unavailable(error);
    }

    const parsed = (await response.json().catch(() => ({}))) as TokenResponse;

    return { ...parsed, status: response.status };
  }

  private async verifyIdToken(found: Discovery, idToken: string, expectedNonce?: string): Promise<JWTPayload> {
    const { context } = this;
    this.keys ??= createRemoteJWKSet(new URL(found.jwks_uri), { [customFetch]: (url, init) => context.fetch(url, init as RequestInit) });
    try {
      const { payload } = await jwtVerify(idToken, this.keys, {
        issuer: found.issuer,
        audience: this.options.clientId,
        algorithms: this.algorithms,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['sub', 'exp', 'iat']
      });
      if (expectedNonce !== undefined && (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, expectedNonce))) {
        throw new AuthenticationError('invalid', 'Nonce mismatch');
      }

      return payload;
    } catch (error) {
      throw this.describeVerifyFailure(error);
    }
  }

  private describeVerifyFailure(error: unknown): AuthenticationError {
    if (error instanceof AuthenticationError) {
      return error;
    }

    if (error instanceof joseErrors.JWTExpired) {
      return new AuthenticationError('expired', 'ID token expired');
    }

    const isNetworkFailure =
      error instanceof joseErrors.JWKSTimeout ||
      (error instanceof Error && !(error instanceof joseErrors.JOSEError) && /fetch|network|ECONN/i.test(error.message));

    return isNetworkFailure ? unavailable(error) : new AuthenticationError('invalid', 'ID token rejected');
  }

  private async readUserInfo(found: Discovery, accessToken: string, subject: unknown): Promise<Record<string, unknown>> {
    const response = await this.context.fetch(found.userinfo_endpoint!, { headers: { authorization: `Bearer ${accessToken}` } }).catch((error: unknown) => {
      throw unavailable(error);
    });
    const document = response.ok ? ((await response.json().catch(() => undefined)) as Record<string, unknown> | undefined) : undefined;

    // User info is only believed if it is about the same subject as the verified ID token.
    return document && document.sub === subject ? document : {};
  }

  private async toResult(found: Discovery, tokens: TokenResponse, expectedNonce: string | undefined): Promise<AuthResult> {
    if (!tokens.id_token) {
      throw new AuthenticationError('invalid', 'No ID token');
    }

    const payload = await this.verifyIdToken(found, tokens.id_token, expectedNonce);
    const userInfo =
      this.options.useUserInfo && found.userinfo_endpoint && tokens.access_token ? await this.readUserInfo(found, tokens.access_token, payload.sub) : {};
    const claims: Record<string, unknown> = { ...userInfo, ...payload };
    const name = readPath(claims, this.options.nameClaim ?? 'name');
    const sessionState: SessionState = { refreshToken: tokens.refresh_token, idToken: tokens.id_token };

    return {
      subject: String(payload.sub),
      name: typeof name === 'string' ? name : undefined,
      email: typeof claims.email === 'string' ? claims.email : undefined,
      groups: toGroups(readPath(claims, this.groupsClaim)),
      claims,
      sessionState: sessionState as Json,
      credentials: { accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
      // With no refresh token the session cannot outlive the ID token.
      ...(tokens.refresh_token || typeof payload.exp !== 'number' ? {} : { expiresAt: payload.exp * 1000 })
    };
  }

  async begin(request: { loginHint?: string }): Promise<{ redirectUrl: string; state: Json }> {
    const found = await this.readDiscovery();
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const target = new URL(found.authorization_endpoint);
    target.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.options.clientId,
      redirect_uri: this.context.callbackUrl,
      scope: this.scopes.join(' '),
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(request.loginHint ? { login_hint: request.loginHint } : {})
    }).toString();

    return { redirectUrl: target.href, state: { state, nonce, verifier } satisfies LoginState };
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

    const found = await this.readDiscovery();
    const tokens = await this.callTokenEndpoint(found, {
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

    return this.toResult(found, tokens, login.nonce);
  }

  async refresh(session: { subject: string; sessionState: Json }): Promise<AuthResult | null> {
    const previous = (session.sessionState ?? {}) as SessionState;
    if (!previous.refreshToken) {
      return null;
    }

    const found = await this.readDiscovery();
    const tokens = await this.callTokenEndpoint(found, { grant_type: 'refresh_token', refresh_token: previous.refreshToken });
    if (tokens.status >= 500) {
      throw unavailable();
    }

    if (tokens.status >= 400 || tokens.error) {
      return null; // The provider no longer honours the session.
    }

    const result = await this.toResult(
      found,
      { ...tokens, refresh_token: tokens.refresh_token ?? previous.refreshToken, id_token: tokens.id_token ?? previous.idToken },
      undefined
    );

    return result.subject === session.subject ? result : null;
  }

  async logout(session: { subject: string; sessionState: Json }): Promise<{ redirectUrl?: string }> {
    const found = await this.readDiscovery();
    if (!found.end_session_endpoint || !isSecureAddress(found.end_session_endpoint)) {
      return {};
    }

    const target = new URL(found.end_session_endpoint);
    const previous = (session.sessionState ?? {}) as SessionState;
    target.search = new URLSearchParams({
      client_id: this.options.clientId,
      ...(previous.idToken ? { id_token_hint: previous.idToken } : {}),
      ...(this.options.postLogoutRedirectUri ? { post_logout_redirect_uri: this.options.postLogoutRedirectUri } : {})
    }).toString();

    return { redirectUrl: target.href };
  }
}

export function createOidcAuthenticator(options: OidcOptions, context: AuthenticatorContext): Authenticator {
  return new OidcAuthenticator(options, context);
}

export default createOidcAuthenticator;
