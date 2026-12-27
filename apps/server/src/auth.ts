import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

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

/** Single-user server authenticator supporting bearer tokens and HttpOnly browser session cookies. */
export class ServerAuth {
  private readonly sessions = new Map<string, { expiresAt: number; generation: string }>();

  constructor(
    private readonly expectedToken?: string,
    private readonly onExpire?: (generation: string) => void
  ) {}

  get requiresAuth(): boolean {
    return Boolean(this.expectedToken);
  }

  verifyToken(candidate: string | undefined): boolean {
    if (!this.expectedToken) {
      return true;
    }

    return typeof candidate === 'string' && candidate.length > 0 && safeEqual(candidate, this.expectedToken);
  }

  createSession(): string {
    const id = randomBytes(32).toString('hex');
    this.sessions.set(id, { expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000, generation: randomBytes(16).toString('hex') });

    return id;
  }

  hasSession(sessionId: string | undefined): boolean {
    if (!sessionId) {
      return false;
    }

    const expiresAt = this.sessions.get(sessionId)?.expiresAt;
    if (expiresAt === undefined) {
      return false;
    }

    if (expiresAt <= Date.now()) {
      this.deleteSession(sessionId);

      return false;
    }

    return true;
  }

  generation(id?: string) {
    return id && this.hasSession(id) ? this.sessions.get(id)?.generation : undefined;
  }

  deleteSession(sessionId: string | undefined): void {
    if (sessionId) {
      const session = this.sessions.get(sessionId);
      this.sessions.delete(sessionId);
      if (session) {
        this.onExpire?.(session.generation);
      }
    }
  }

  isAuthorized(request: IncomingMessage, url: URL): boolean {
    if (!this.expectedToken) {
      return true;
    }

    const sessionId = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (this.hasSession(sessionId)) {
      return true;
    }

    const header = request.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const token = header.slice('Bearer '.length).trim();

      return this.verifyToken(token) || this.hasSession(token);
    }

    const queryToken = url.searchParams.get('token') ?? undefined;
    if (queryToken) {
      return this.verifyToken(queryToken);
    }

    return false;
  }
}
