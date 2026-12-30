import { createHash, randomBytes } from 'node:crypto';
import { sanitizeReturnTo } from './return-to';
import { AuthenticationError, type AuthFailureKind } from '@mempengy/hub-sdk/errors';
import type { AuthCallbackRequest, AuthResult, Authenticator } from '@mempengy/hub-sdk/authenticator';
import type { Json } from '@mempengy/hub-sdk/json';
import type { ModuleLogger } from '@mempengy/hub-sdk/context';
import type { ModelAuthorizerUser } from '../model-authorizer';
import type { ServerAuth } from '../auth';
import type { SessionRecord, SessionUser } from '../state/session-store';
import { AttributeError, extractAttributes } from './attributes';
import type { AuthenticatorConfig } from './config';
import type { LoginStateStore } from './login-state';
import type { SecretBox } from './secret-box';
import type { LoginThrottle } from './throttle';

export interface LoadedAuthenticator {
  config: AuthenticatorConfig;
  instance: Authenticator;
}

/** Why a sign-in did not happen, in words that are safe to show. */
export type SignInFailureKind = AuthFailureKind | 'throttled' | 'attribute' | 'unknown';

export class SignInFailure extends Error {
  constructor(
    readonly kind: SignInFailureKind,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'SignInFailure';
  }
}

const FAILURE_WORDS: Record<AuthFailureKind, string> = {
  denied: 'You are not allowed to sign in here.',
  invalid: 'Sign-in failed. Check your details and try again.',
  unavailable: 'The sign-in service is not available. Try again later.',
  expired: 'That sign-in has expired. Start again.'
};

export interface HubAuthOptions {
  authenticators: LoadedAuthenticator[];
  adminGroups: string[];
  auth: ServerAuth;
  loginState: LoginStateStore;
  box: SecretBox;
  throttle: LoginThrottle;
  logger: ModuleLogger;
  /** Longest a module call may take. */
  moduleTimeoutMs?: number;
  /** Most module calls at once, per authenticator. */
  moduleConcurrency?: number;
  /** Told what each person's session says (groups and named attributes), so computers can be started as them. */
  identities?: { note(ownerId: string, identity: { groups: string[]; attributes: Record<string, string | number> }): void };
  now?: () => number;
}

interface Sealed {
  sessionState?: Json;
  credentials?: { accessToken?: string; refreshToken?: string };
  claims: Record<string, unknown>;
}

const LOGIN_LIFETIME_MS = 10 * 60_000;
const MAX_SESSION_MS = 30 * 86400_000;

export interface ProviderSummary {
  id: string;
  displayName: string;
  kind: 'redirect' | 'credentials';
  fields?: { name: string; label: string; secret?: boolean }[];
}

function hashOf(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url');
}

/**
 * The Hub's side of sign-in. A module proves identity; everything else is here: the single-use browser-bound `state`, rate limiting,
 * the user ID namespace, attributes, groups and roles, encrypted session secrets, refresh and logout.
 */
export class HubAuth {
  private readonly byId = new Map<string, LoadedAuthenticator>();
  private readonly active = new Map<string, number>();
  private readonly refreshing = new Map<string, Promise<SessionRecord | undefined>>();

  constructor(private readonly options: HubAuthOptions) {
    for (const loaded of options.authenticators) {
      this.byId.set(loaded.config.id, loaded);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  providers(): ProviderSummary[] {
    return [...this.byId.values()].map(({ config, instance }) => ({
      id: config.id,
      displayName: config.displayName,
      kind: instance.kind,
      ...(instance.kind === 'credentials' ? { fields: instance.fields } : {})
    }));
  }

  metadata(id: string): { contentType: string; body: string } | undefined {
    return this.byId.get(id)?.instance.metadata?.();
  }

  /** Calls a module with a timeout and a concurrency limit. Every failure becomes a `SignInFailure` with safe words. */
  private async guard<Result>(id: string, call: () => Promise<Result>): Promise<Result> {
    const limit = this.options.moduleConcurrency ?? 8;
    const running = this.active.get(id) ?? 0;
    if (running >= limit) {
      throw new SignInFailure('unavailable', FAILURE_WORDS.unavailable);
    }

    this.active.set(id, running + 1);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new AuthenticationError('unavailable', 'timeout')), this.options.moduleTimeoutMs ?? 15_000);
      });

      return await Promise.race([call(), timeout]);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw new SignInFailure(error.kind, FAILURE_WORDS[error.kind]);
      }

      // The error may carry credentials, so only its class is logged.
      this.options.logger.warn('authenticator failed unexpectedly', { authenticator: id, reason: error instanceof Error ? error.name : 'unknown' });
      throw new SignInFailure('unavailable', FAILURE_WORDS.unavailable);
    } finally {
      clearTimeout(timer);
      this.active.set(id, (this.active.get(id) ?? 1) - 1);
    }
  }

  private loaded(id: string): LoadedAuthenticator {
    const found = this.byId.get(id);
    if (!found) {
      throw new SignInFailure('unknown', 'Unknown sign-in method.');
    }

    return found;
  }

  /** Redirect flows, step one. The returned secret goes into a cookie that only this browser holds. */
  async begin(id: string, request: { loginHint?: string; returnTo?: string }): Promise<{ redirectUrl: string; browserSecret: string }> {
    const { instance } = this.loaded(id);
    if (instance.kind !== 'redirect' || !instance.begin) {
      throw new SignInFailure('unknown', 'Unknown sign-in method.');
    }

    const started = await this.guard(id, () => instance.begin!({ loginHint: request.loginHint }));
    const browserSecret = randomBytes(32).toString('base64url');
    const returnTo = sanitizeReturnTo(request.returnTo);
    await this.options.loginState.put(hashOf(browserSecret), {
      authenticatorId: id,
      state: started.state,
      expiresAt: this.now() + LOGIN_LIFETIME_MS,
      returnTo
    });

    return { redirectUrl: started.redirectUrl, browserSecret };
  }

  /** Redirect flows, step two. Refuses a callback with no matching browser, or one used before, or one for another authenticator. */
  async complete(id: string, request: AuthCallbackRequest, browserSecret: string | undefined): Promise<{ sessionId: string; returnTo: string }> {
    const { instance } = this.loaded(id);
    if (instance.kind !== 'redirect' || !instance.complete) {
      throw new SignInFailure('unknown', 'Unknown sign-in method.');
    }

    const attempt = browserSecret ? await this.options.loginState.take(hashOf(browserSecret)) : undefined;
    if (!attempt || attempt.authenticatorId !== id || attempt.expiresAt <= this.now()) {
      throw new SignInFailure('expired', FAILURE_WORDS.expired);
    }

    const result = await this.guard(id, () => instance.complete!(request, attempt.state));

    return { sessionId: await this.establish(id, result), returnTo: attempt.returnTo };
  }

  /** Credentials flows. `clientKey` identifies the caller (its address) for rate limiting. */
  async verify(id: string, credentials: Record<string, string>, clientKey: string): Promise<{ sessionId: string }> {
    const { instance } = this.loaded(id);
    if (instance.kind !== 'credentials' || !instance.verify) {
      throw new SignInFailure('unknown', 'Unknown sign-in method.');
    }

    const fields = instance.fields ?? [];
    const clean: Record<string, string> = {};
    for (const field of fields) {
      const value = credentials[field.name];
      clean[field.name] = typeof value === 'string' && value.length <= 1024 ? value : '';
    }

    // Per client, and per account name where the form has one, so one attacker cannot lock everyone out and one account cannot be guessed at.
    const keys = [`${id}|ip|${clientKey}`, ...(clean.username ? [`${id}|user|${clean.username.toLowerCase()}`] : [])];
    const retryAfter = Math.max(...keys.map((key) => this.options.throttle.retryAfterSeconds(key)));
    if (retryAfter > 0) {
      throw new SignInFailure('throttled', 'Too many attempts. Try again later.', retryAfter);
    }

    // An empty secret never reaches the module, so a module bug cannot turn it into an anonymous sign-in.
    if (fields.some((field) => field.secret && clean[field.name].trim() === '')) {
      keys.forEach((key) => this.options.throttle.recordFailure(key));
      throw new SignInFailure('invalid', FAILURE_WORDS.invalid);
    }

    try {
      const result = await this.guard(id, () => instance.verify!(clean));
      const sessionId = await this.establish(id, result);
      keys.forEach((key) => this.options.throttle.recordSuccess(key));

      return { sessionId };
    } catch (error) {
      if (error instanceof SignInFailure && (error.kind === 'invalid' || error.kind === 'denied')) {
        keys.forEach((key) => this.options.throttle.recordFailure(key));
      }

      throw error;
    }
  }

  private buildUser(config: AuthenticatorConfig, result: AuthResult): SessionUser {
    if (typeof result.subject !== 'string' || !result.subject.trim() || result.subject.length > 256 || /[\u0000-\u001f]/.test(result.subject)) {
      throw new SignInFailure('invalid', FAILURE_WORDS.invalid);
    }

    const groups = (Array.isArray(result.groups) ? result.groups : [])
      .filter((group): group is string => typeof group === 'string' && group.length <= 256)
      .slice(0, 200);
    let attributes: Record<string, string | number>;
    try {
      attributes = extractAttributes(config.attributes, { sub: result.subject, email: result.email, name: result.name, ...result.claims });
    } catch (error) {
      if (error instanceof AttributeError) {
        throw new SignInFailure('attribute', error.message);
      }

      throw error;
    }

    return {
      id: `${config.id}:${result.subject}`,
      authenticatorId: config.id,
      subject: result.subject,
      name:
        typeof result.name === 'string' && result.name.trim() && result.name.length <= 256 && !/[\u0000-\u001f\u007f]/.test(result.name)
          ? result.name.trim()
          : undefined,
      email: typeof result.email === 'string' ? result.email : undefined,
      groups,
      attributes,
      role: groups.some((group) => this.options.adminGroups.includes(group)) ? 'admin' : 'member'
    };
  }

  private seal(result: AuthResult): string {
    const sealed: Sealed = { sessionState: result.sessionState, credentials: result.credentials, claims: result.claims ?? {} };

    return this.options.box.seal(sealed);
  }

  private async establish(id: string, result: AuthResult): Promise<string> {
    const { config } = this.loaded(id);
    const user = this.buildUser(config, result);
    const lifetime = typeof result.expiresAt === 'number' ? Math.min(MAX_SESSION_MS, result.expiresAt - this.now()) : MAX_SESSION_MS;
    if (lifetime <= 0) {
      throw new SignInFailure('expired', FAILURE_WORDS.expired);
    }

    this.options.logger.info('sign-in', { authenticator: id, user: user.id, role: user.role });

    return this.options.auth.createSession({ user, sealed: this.seal(result), refreshedAt: this.now(), expiresAt: this.now() + lifetime });
  }

  /** The live session, refreshed with its module when it is older than the configured age. Undefined when it has ended. */
  async fresh(sessionId: string | undefined): Promise<SessionRecord | undefined> {
    const record = await this.options.auth.getSession(sessionId);
    if (!record?.user || !sessionId) {
      return record;
    }

    const loaded = this.byId.get(record.user.authenticatorId);
    const age = (this.now() - (record.refreshedAt ?? 0)) / 1000;
    if (!loaded?.instance.refresh || age < loaded.config.refreshAfterSeconds) {
      return record;
    }

    let pending = this.refreshing.get(sessionId);
    if (!pending) {
      pending = this.refresh(sessionId, record, loaded).finally(() => this.refreshing.delete(sessionId));
      this.refreshing.set(sessionId, pending);
    }

    return pending;
  }

  private async refresh(sessionId: string, record: SessionRecord, loaded: LoadedAuthenticator): Promise<SessionRecord | undefined> {
    const user = record.user!;
    const sealed = (record.sealed ? this.options.box.open<Sealed>(record.sealed) : undefined) ?? { claims: {} };
    const end = async () => {
      await this.options.auth.deleteSession(sessionId);

      return undefined;
    };

    let result: AuthResult | null;
    try {
      result = await this.guard(user.authenticatorId, () => loaded.instance.refresh!({ subject: user.subject, sessionState: sealed.sessionState ?? null }));
    } catch (error) {
      const tooOld = loaded.config.maxClaimAgeSeconds !== undefined && (this.now() - (record.refreshedAt ?? 0)) / 1000 > loaded.config.maxClaimAgeSeconds;
      if (error instanceof SignInFailure && error.kind === 'unavailable' && !tooOld) {
        return record; // The identity provider is down: keep the session until its claims are too old.
      }

      return end();
    }

    // A module can only refresh the user it was asked about.
    if (!result || result.subject !== user.subject) {
      return end();
    }

    let next: SessionUser;
    try {
      next = this.buildUser(loaded.config, result);
    } catch {
      return end();
    }

    const patch = { user: next, sealed: this.seal(result), refreshedAt: this.now() };
    await this.options.auth.updateSession(sessionId, patch);

    return { ...record, ...patch };
  }

  /** What model authorizers and compute need to know about the caller. Undefined for a session with no Hub user. */
  userOf(record: SessionRecord): ModelAuthorizerUser | undefined {
    if (!record.user) {
      return undefined;
    }

    const sealed = record.sealed ? this.options.box.open<Sealed>(record.sealed) : undefined;
    this.options.identities?.note(record.user.id, { groups: record.user.groups, attributes: record.user.attributes });

    return {
      issuer: record.user.authenticatorId,
      id: record.user.id,
      sessionGeneration: record.generation,
      name: record.user.name,
      email: record.user.email,
      groups: record.user.groups,
      attributes: record.user.attributes,
      claims: sealed?.claims ?? {},
      ...(sealed?.credentials ? { credentials: sealed.credentials } : {})
    };
  }

  /** Ends the session and asks the module for a single-logout address, if it has one. A module failure never keeps a session alive. */
  async logout(sessionId: string): Promise<{ redirectUrl?: string }> {
    const record = await this.options.auth.getSession(sessionId);
    let redirectUrl: string | undefined;
    const loaded = record?.user ? this.byId.get(record.user.authenticatorId) : undefined;
    if (record?.user && loaded?.instance.logout) {
      const sealed = (record.sealed ? this.options.box.open<Sealed>(record.sealed) : undefined) ?? { claims: {} };
      try {
        const outcome = await this.guard(record.user.authenticatorId, () =>
          loaded.instance.logout!({ subject: record.user!.subject, sessionState: sealed.sessionState ?? null })
        );
        redirectUrl = outcome.redirectUrl;
      } catch {
        // Sign out locally regardless.
      }
    }

    await this.options.auth.deleteSession(sessionId);

    return redirectUrl ? { redirectUrl } : {};
  }
}
