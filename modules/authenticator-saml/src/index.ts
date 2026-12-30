import { randomBytes, timingSafeEqual } from 'node:crypto';
import { InMemoryCacheProvider, SAML, SamlStatusError, ValidateInResponseTo, type CacheItem, type CacheProvider, type Profile } from '@node-saml/node-saml';
import { AuthenticationError, ModuleConfigError } from '@mempengy/hub-sdk/errors';
import type { AuthCallbackRequest, AuthResult, Authenticator, AuthenticatorContext, SharedCache } from '@mempengy/hub-sdk/authenticator';
import type { Json } from '@mempengy/hub-sdk/json';

/** The contract version this module was written for. */
export const apiVersion = 1;

export interface SamlOptions {
  /** The identity provider's single sign-on address (HTTP-Redirect binding). */
  entryPoint: string;
  /** The identity provider's entity ID. Responses from any other issuer are refused. */
  idpIssuer: string;
  /** The identity provider's signing certificate or certificates (PEM). More than one lets it roll its key. */
  idpCert: string | string[];
  /** This service's entity ID. Defaults to the metadata address. Assertions must be addressed to it. */
  entityId?: string;
  /** Sign requests, and publish the certificate in metadata. Use `{ env: NAME }` for the key in the file. */
  signingPrivateKey?: string;
  signingCert?: string;
  /** Which attributes hold the groups, name and email. Defaults `groups`, `displayName` and `email`. */
  groupsAttribute?: string;
  nameAttribute?: string;
  emailAttribute?: string;
  /** Require the assertion itself to be signed, not only the response around it. Default true. */
  wantAssertionsSigned?: boolean;
  /** How long a session lasts, since a SAML sign-in cannot be refreshed. Default 8 hours. */
  sessionSeconds?: number;
  /** Clock difference tolerated with the identity provider. Default 60 seconds. */
  clockSkewSeconds?: number;
}

interface LoginState {
  relayState: string;
}

const DEFAULT_SESSION_SECONDS = 8 * 3600;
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

function validateOptions(options: SamlOptions): void {
  const hasText = (value: unknown) => typeof value === 'string' && value !== '';
  const hasCerts = Array.isArray(options?.idpCert) ? options.idpCert.length > 0 && options.idpCert.every(hasText) : hasText(options?.idpCert);
  if (!options || !hasText(options.entryPoint) || !hasText(options.idpIssuer) || !hasCerts) {
    throw new ModuleConfigError('The SAML authenticator needs `entryPoint`, `idpIssuer` and `idpCert`');
  }

  try {
    if (!isSecureAddress(options.entryPoint)) {
      throw new Error('insecure');
    }
  } catch {
    throw new ModuleConfigError('`entryPoint` must be an https address');
  }

  if (Boolean(options.signingPrivateKey) !== Boolean(options.signingCert)) {
    throw new ModuleConfigError('`signingPrivateKey` and `signingCert` go together');
  }
}

function attributeText(profile: Profile, name: string): string | undefined {
  const value = profile[name];
  const first = Array.isArray(value) ? value[0] : value;

  return typeof first === 'string' && first !== '' ? first : undefined;
}

function attributeList(profile: Profile, name: string): string[] {
  const value = profile[name];
  const list = Array.isArray(value) ? value : [value];

  return list.filter((item): item is string => typeof item === 'string' && item !== '');
}

/** Maps the library's failure to one of the Hub's kinds without ever showing its text to the user. */
function describeFailure(error: unknown): AuthenticationError {
  if (error instanceof AuthenticationError) {
    return error;
  }

  if (error instanceof SamlStatusError) {
    const isRefusal = /AuthnFailed|RequestDenied|NoPassive|NoAuthnContext/.test(error.xmlStatus);

    return new AuthenticationError(isRefusal ? 'denied' : 'invalid', 'The identity provider refused the sign-in');
  }

  const message = error instanceof Error ? error.message : '';
  // The library checks the confirmation's own time window first, so a late response reports as a missing confirmation; a wrong recipient does too, and is shown as expired, which only changes the wording the user sees.
  if (/expired|NotOnOrAfter|too old|No valid subject confirmation/i.test(message)) {
    return new AuthenticationError('expired', 'The assertion has expired');
  }

  return new AuthenticationError('invalid', 'The response was rejected');
}

const REPLAY_TTL_MS = 15 * 60 * 1000;

function cacheProviderFor(shared: SharedCache | undefined): CacheProvider {
  if (!shared) {
    return new InMemoryCacheProvider({ keyExpirationPeriodMs: REPLAY_TTL_MS });
  }

  return {
    async saveAsync(key: string, value: string): Promise<CacheItem | null> {
      const existing = await shared.get(key);
      if (existing !== null) {
        return null;
      }

      const item: CacheItem = { value, createdAt: Date.now() };
      await shared.set(key, JSON.stringify(item), REPLAY_TTL_MS);

      return item;
    },
    async getAsync(key: string): Promise<string | null> {
      const raw = await shared.get(key);
      if (raw === null) {
        return null;
      }

      return (JSON.parse(raw) as CacheItem).value;
    },
    async removeAsync(key: string | null): Promise<string | null> {
      if (key === null) {
        return null;
      }

      const raw = await shared.delete(key);

      return raw === null ? null : (JSON.parse(raw) as CacheItem).value;
    }
  };
}

/** SAML 2.0 sign-in: the Hub is the service provider, the browser posts the signed response back. */
class SamlAuthenticator implements Authenticator {
  readonly apiVersion = 1 as const;
  readonly kind = 'redirect' as const;
  private readonly saml: SAML;
  private readonly entityId: string;

  constructor(
    private readonly options: SamlOptions,
    private readonly context: AuthenticatorContext
  ) {
    validateOptions(options);
    this.entityId = options.entityId ?? this.metadataAddress();
    this.saml = new SAML({
      entryPoint: options.entryPoint,
      callbackUrl: context.callbackUrl,
      issuer: this.entityId,
      audience: this.entityId,
      idpIssuer: options.idpIssuer,
      idpCert: options.idpCert,
      wantAssertionsSigned: options.wantAssertionsSigned ?? true,
      wantAuthnResponseSigned: false,
      acceptedClockSkewMs: (options.clockSkewSeconds ?? 60) * 1000,
      // Every response must answer a request this Hub made and no assertion is accepted twice.
      validateInResponseTo: ValidateInResponseTo.always,
      rejectReplayedAssertions: true,
      cacheProvider: cacheProviderFor(context.cache),
      requestIdExpirationPeriodMs: REPLAY_TTL_MS,
      ...(options.signingPrivateKey ? { privateKey: options.signingPrivateKey, publicCert: options.signingCert, signatureAlgorithm: 'sha256' as const } : {})
    });
  }

  private metadataAddress(): string {
    return this.context.callbackUrl.replace(/\/callback$/, '/metadata');
  }

  async begin(): Promise<{ redirectUrl: string; state: Json }> {
    const relayState = randomBytes(24).toString('base64url');
    const redirectUrl = await this.saml.getAuthorizeUrlAsync(relayState, undefined, {});

    return { redirectUrl, state: { relayState } satisfies LoginState };
  }

  async complete(request: AuthCallbackRequest, saved: Json): Promise<AuthResult> {
    const login = saved as unknown as LoginState;
    const { SAMLResponse: response, RelayState: relayState } = request.form;
    if (request.method !== 'POST' || !response) {
      throw new AuthenticationError('invalid', 'No SAML response');
    }

    // Only sign-ins this Hub started are accepted, so the response is tied to this browser's attempt.
    if (!relayState || !safeEqual(relayState, login.relayState)) {
      throw new AuthenticationError('invalid', 'Relay state mismatch');
    }

    let profile: Profile | null;
    try {
      ({ profile } = await this.saml.validatePostResponseAsync({ SAMLResponse: response, RelayState: relayState }));
    } catch (error) {
      throw describeFailure(error);
    }

    if (!profile?.nameID) {
      throw new AuthenticationError('invalid', 'The assertion has no subject');
    }

    return this.toResult(profile);
  }

  private toResult(profile: Profile): AuthResult {
    const { groupsAttribute = 'groups', nameAttribute = 'displayName', emailAttribute = 'email', sessionSeconds = DEFAULT_SESSION_SECONDS } = this.options;
    const claims: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(profile)) {
      if (typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))) {
        claims[name] = value;
      }
    }

    return {
      subject: profile.nameID,
      name: attributeText(profile, nameAttribute),
      email: attributeText(profile, emailAttribute) ?? (profile.nameIDFormat?.endsWith('emailAddress') ? profile.nameID : undefined),
      groups: attributeList(profile, groupsAttribute),
      claims,
      // A SAML session cannot be refreshed, so it ends on its own clock.
      expiresAt: Date.now() + sessionSeconds * 1000
    };
  }

  metadata(): { contentType: string; body: string } {
    const certificate = this.options.signingCert ?? null;

    return { contentType: 'application/samlmetadata+xml', body: this.saml.generateServiceProviderMetadata(null, certificate) };
  }
}

export function createSamlAuthenticator(options: SamlOptions, context: AuthenticatorContext): Authenticator {
  return new SamlAuthenticator(options, context);
}

export default createSamlAuthenticator;
