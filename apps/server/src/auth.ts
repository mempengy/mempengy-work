import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { InMemorySessionStore, type SessionRecord, type SessionStore } from './state/session-store';

export const SESSION_COOKIE_NAME = 'pengy_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function safeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left);
  const rightBuf = Buffer.from(right);
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }

  return timingSafeEqual(leftBuf, rightBuf);
}

/** Parses a named cookie from an HTTP Cookie header. */
export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }

  for (const part of cookieHeader.split(';')) {
    const equals = part.indexOf('=');
    if (equals < 0) {
      continue;
    }

    const key = part.slice(0, equals).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(equals + 1).trim());
    }
  }

  return undefined;
}

/** Detects whether the incoming request arrived over HTTPS (directly or via reverse proxy). */
export function isSecureRequest(request: IncomingMessage): boolean {
  const forwarded = request.headers['x-forwarded-proto'];
  if (typeof forwarded === 'string' && forwarded.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }

  return Boolean((request.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

/** Formats the Set-Cookie header for a browser session. */
export function formatSessionCookie(sessionId: string, secure: boolean, maxAge = SESSION_MAX_AGE_SECONDS): string {
  const parts = [`${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAge}`];
  if (secure) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/** Single-user server authenticator supporting bearer tokens and HttpOnly browser session cookies. Sessions live in a `SessionStore`. */
export class ServerAuth {
  constructor(
    private readonly expectedToken?: string,
    private readonly onExpire?: (generation: string) => void,
    private readonly store: SessionStore = new InMemorySessionStore(),
    /** In Hub mode only a live session signs anyone in: no access token, no query token. */
    private readonly hasHub = false
  ) {}

  get requiresAuth(): boolean {
    return this.hasHub || Boolean(this.expectedToken);
  }

  verifyToken(candidate: string | undefined): boolean {
    if (this.hasHub) {
      return false;
    }

    if (!this.expectedToken) {
      return true;
    }

    return typeof candidate === 'string' && candidate.length > 0 && safeEqual(candidate, this.expectedToken);
  }

  async createSession(extra: Partial<Omit<SessionRecord, 'generation'>> = {}): Promise<string> {
    const id = randomBytes(32).toString('hex');
    await this.store.put(id, { expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000, ...extra, generation: randomBytes(16).toString('hex') });

    return id;
  }

  /** Replaces what is known about a live session, keeping its generation. False when the session is gone. */
  async updateSession(sessionId: string, patch: Partial<Omit<SessionRecord, 'generation'>>): Promise<boolean> {
    const record = await this.getSession(sessionId);
    if (!record) {
      return false;
    }

    await this.store.put(sessionId, { ...record, ...patch });

    return true;
  }

  /** The live record for a session, or undefined. An expired record is deleted on the way. */
  async getSession(sessionId: string | undefined): Promise<SessionRecord | undefined> {
    if (!sessionId) {
      return undefined;
    }

    const record = await this.store.get(sessionId);
    if (!record) {
      return undefined;
    }

    if (record.expiresAt <= Date.now()) {
      await this.deleteSession(sessionId);

      return undefined;
    }

    return record;
  }

  async hasSession(sessionId: string | undefined): Promise<boolean> {
    return (await this.getSession(sessionId)) !== undefined;
  }

  async generation(id?: string): Promise<string | undefined> {
    const session = await this.getSession(id);

    return session?.generation;
  }

  async deleteSession(sessionId: string | undefined): Promise<void> {
    if (sessionId) {
      const session = await this.store.delete(sessionId);
      if (session) {
        this.onExpire?.(session.generation);
      }
    }
  }

  async isAuthorized(request: IncomingMessage, url: URL): Promise<boolean> {
    if (!this.requiresAuth) {
      return true;
    }

    const sessionId = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (await this.hasSession(sessionId)) {
      return true;
    }

    const header = request.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const token = header.slice('Bearer '.length).trim();

      return this.verifyToken(token) || (await this.hasSession(token));
    }

    if (this.hasHub) {
      return false;
    }

    const queryToken = url.searchParams.get('token') ?? undefined;
    if (queryToken) {
      return this.verifyToken(queryToken);
    }

    return false;
  }
}
