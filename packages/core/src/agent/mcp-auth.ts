import { copy, theme } from '@mempengy/themes/active';
import { renderOAuthPage } from '../oauth-page';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  OAuthError,
  OAuthErrorCode,
  UnauthorizedError,
  type AuthProvider,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens
} from '@modelcontextprotocol/client';
import type { Cipher } from '../settings';
import type { TextFile, UserTexts } from '../user-files';
import { joinRecords } from '../user-files/join-texts';

/** How a remote server is authenticated, beyond plain headers. */
export type McpAuth =
  | { type: 'oauth'; clientId?: string; clientSecret?: string; scope?: string }
  | { type: 'client_credentials'; clientId: string; clientSecret: string; scope?: string; issuer?: string };

/** Fixed, so the redirect address a server registered earlier stays valid between runs. */
export const OAUTH_PORT = 47617;

const DISCOVERY_TIMEOUT = 10_000;

/** What we keep per server after sign-in: the client the server registered for us, and its tokens. */
interface Record_ {
  clientInfo?: unknown;
  tokens?: unknown;
}

/**
 * Sign-in state for all servers, encrypted at rest as one blob (macOS Keychain-backed in the app).
 * Without working encryption it lives in memory only: a token is never written in plain text.
 */
export class OAuthStore {
  private records: Record<string, Record_> = {};
  private inflight = new Map<string, Promise<void>>();

  private readonly file: TextFile;

  constructor(
    texts: UserTexts,
    private cipher: Cipher
  ) {
    this.file = texts.file('mcp-oauth.json', {
      isPrivate: true,
      // The text is encrypted whole, so two servers' sign-ins are joined on what it says.
      join: ({ base, mine, theirs }) => {
        const [before, here, there] = [base, mine, theirs].map((text) => this.parse(text));

        return here && there ? this.cipher.encrypt(JSON.stringify(joinRecords(before ?? {}, here, there))) : mine;
      }
    });
    this.reload();
  }

  private parse(text: string | undefined): Record<string, Record_> | undefined {
    try {
      return text !== undefined && this.cipher.available() ? (JSON.parse(this.cipher.decrypt(text)) as Record<string, Record_>) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Reads the file again, for sign-ins and sign-outs made by another server. A file that is missing or cannot be read leaves what is
   * held: signing out writes the file, it never removes it.
   */
  reload() {
    this.records = this.parse(this.file.read()) ?? this.records;
  }

  get(name: string): Record_ {
    return this.records[name] ?? {};
  }

  set(name: string, patch: Record_) {
    this.records[name] = { ...this.records[name], ...patch };
    this.save();
  }

  clear(name: string) {
    delete this.records[name];
    this.save();
  }

  /** Forgets stored tokens while keeping any dynamically registered client info. */
  clearTokens(name: string) {
    if (!this.records[name]?.tokens) {
      return;
    }

    const { tokens: _t, ...rest } = this.records[name];
    this.records[name] = rest;
    this.save();
  }

  /** Runs `fn` at most once at a time per server, sharing the in-flight promise with concurrent callers. */
  refreshing(name: string, fn: () => Promise<void>): Promise<void> {
    const existing = this.inflight.get(name);
    if (existing) {
      return existing;
    }

    const pending = fn().finally(() => {
      if (this.inflight.get(name) === pending) {
        this.inflight.delete(name);
      }
    });
    this.inflight.set(name, pending);

    return pending;
  }

  private save() {
    if (!this.cipher.available()) {
      return;
    }

    this.file.write(this.cipher.encrypt(JSON.stringify(this.records)));
  }
}

/** Thrown while loading tools in the background when a server needs the user to sign in. */
export class SignInRequired extends Error {
  constructor() {
    super(copy.system.auth.required);
  }
}

/**
 * OAuth for one server (authorization code with PKCE; the SDK does discovery, registration, PKCE and refresh).
 * `interactive` is false while tools load in the background: needing a sign-in is then reported, and no browser opens.
 */
export class PengyOAuthProvider implements OAuthClientProvider {
  interactive = false;
  needsSignIn = false;
  pendingState = '';
  private verifier = '';
  private discovery?: OAuthDiscoveryState;

  private store: OAuthStore;

  private open: (url: string) => void;

  private port: number;

  private callbackUrl?: string;

  constructor(
    private name: string,
    private cfg: Extract<McpAuth, { type: 'oauth' }>,
    { store, open, port = OAUTH_PORT, callbackUrl }: { store: OAuthStore; open: (url: string) => void; port?: number; callbackUrl?: string }
  ) {
    this.store = store;
    this.open = open;
    this.port = port;
    this.callbackUrl = callbackUrl;
  }

  get redirectUrl() {
    return this.callbackUrl ?? `http://127.0.0.1:${this.port}/callback`;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: theme.brand.appName,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: this.cfg.clientSecret ? 'client_secret_post' : 'none',
      ...(this.cfg.scope ? { scope: this.cfg.scope } : {})
    } as OAuthClientMetadata;
  }

  state() {
    return (this.pendingState = randomBytes(16).toString('hex'));
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    // A client the user registered by hand wins over one the server registered for us.
    if (this.cfg.clientId) {
      return { client_id: this.cfg.clientId, ...(this.cfg.clientSecret ? { client_secret: this.cfg.clientSecret } : {}) };
    }

    return this.store.get(this.name).clientInfo as StoredOAuthClientInformation | undefined;
  }

  saveClientInformation(clientInformation: unknown) {
    this.store.set(this.name, { clientInfo: clientInformation });
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.store.get(this.name).tokens as StoredOAuthTokens | undefined;
  }

  saveTokens(tokens: unknown) {
    this.store.set(this.name, { tokens });
  }

  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }

  codeVerifier() {
    return this.verifier;
  }

  // Lets the SDK check that the code comes back from the same authorization server that was asked (mix-up defense).
  // Kept in memory: a sign-in starts and finishes within one provider.
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.discovery = state;
  }

  discoveryState() {
    return this.discovery;
  }

  redirectToAuthorization(url: URL) {
    if (!this.interactive) {
      this.needsSignIn = true;
      throw new SignInRequired();
    }

    if (!/^https?:$/.test(url.protocol)) {
      throw new Error(copy.system.auth.unsafeServerUrl);
    }

    this.open(url.toString());
  }

  /**
   * Adapts this provider to the transport `AuthProvider` interface, serializing 401 refreshes per server
   * so concurrent requests never present the same rotated refresh token twice.
   */
  asAuthProvider(): AuthProvider {
    return {
      token: async () => this.tokens()?.access_token,
      onUnauthorized: (ctx) =>
        this.store.refreshing(this.name, async () => {
          const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(ctx.response);
          try {
            const outcome = await auth(this, {
              serverUrl: ctx.serverUrl,
              resourceMetadataUrl,
              scope,
              fetchFn: ctx.fetchFn
            });
            if (outcome !== 'AUTHORIZED') {
              throw new UnauthorizedError();
            }
          } catch (e) {
            if (e instanceof OAuthError && e.code !== OAuthErrorCode.ServerError) {
              this.store.clearTokens(this.name);
              this.needsSignIn = true;
            }

            throw e;
          }
        })
    };
  }
}

const PAGE = (title: string, body: string, isOk: boolean) => renderOAuthPage(title, body, isOk);

/** Waits for the browser to come back to the loopback address with `?code=…&state=…`. Only the matching state is accepted. */
export function listenForCallback(port: number, expectedState: () => string, timeoutMs = 5 * 60_000) {
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;
  const close = () => {
    clearTimeout(timer);
    server?.close();
    server?.closeAllConnections?.();
  };

  const ready = new Promise<void>((resolve, rej) => {
    server = createServer();
    server.once('error', (e: NodeJS.ErrnoException) => rej(new Error(e.code === 'EADDRINUSE' ? copy.system.auth.portInUse(port) : e.message)));
    server.listen(port, '127.0.0.1', () => resolve());
  });
  let abort: (e: Error) => void = () => {};
  const result = new Promise<{ code: string; iss?: string }>((resolve, rej) => {
    abort = rej;
    timer = setTimeout(() => {
      close();

      return rej(new Error(copy.system.auth.timedOut));
    }, timeoutMs);
    ready.then(
      () =>
        server!.on('request', (req, resp) => {
          const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (requestUrl.pathname !== '/callback') {
            return void resp.writeHead(404).end();
          }

          const send = (code: number, title: string, body: string) =>
            resp.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE(title, body, code < 400));
          if (requestUrl.searchParams.get('state') !== expectedState()) {
            return send(400, copy.system.auth.page.failed, copy.system.auth.page.mismatchRetry);
          }

          const err = requestUrl.searchParams.get('error');
          const code = requestUrl.searchParams.get('code');
          if (err || !code) {
            send(400, copy.system.auth.page.failed, err ? copy.system.auth.page.serverSaid(err.replace(/[<>&]/g, '')) : copy.system.auth.page.noCode);
            close();

            return rej(new Error(err ? copy.system.auth.refused(err) : copy.system.auth.noCodeReturned));
          }

          send(200, copy.system.auth.page.signedIn, copy.system.auth.page.close);
          close();
          resolve({ code, iss: requestUrl.searchParams.get('iss') ?? undefined });
        }),
      () => {}
    );
  });
  result.catch(() => {}); // the caller awaits it; this keeps an early failure from being reported as unhandled
  /** Stop waiting: `result` rejects, and the port is released. */
  const cancel = () => {
    abort(new Error(copy.system.auth.cancelled));

    return close();
  };

  return { ready, result, close, cancel };
}

export interface CallbackListener {
  ready: Promise<void>;
  result: Promise<{ code: string; iss?: string }>;
  close: () => void;
  cancel: () => void;
}

/** Validates an HTTPS public server URL and builds its `/oauth/connectors/callback` redirect URI. */
export function connectorCallbackUrl(publicUrl: string | undefined): string | undefined {
  if (!publicUrl?.trim()) {
    return undefined;
  }

  const parsed = new URL(publicUrl.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('PENGY_PUBLIC_URL must use https:// for OAuth connectors.');
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}/oauth/connectors/callback`;
}

/**
 * Control-plane OAuth callback router for headless `mempengy-server` / Hub deployments.
 * Replaces loopback `127.0.0.1:47617` with `GET /oauth/connectors/callback` on the public HTTPS origin.
 */
export class OAuthCallbackHub {
  private readonly pending = new Set<{
    expectedState: () => string;
    resolve: (value: { code: string; iss?: string }) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
  }>();

  waitForCallback(expectedState: () => string, timeoutMs = 5 * 60_000): CallbackListener {
    let timer: NodeJS.Timeout | undefined;
    let entry:
      | {
          expectedState: () => string;
          resolve: (value: { code: string; iss?: string }) => void;
          reject: (error: Error) => void;
          cleanup: () => void;
        }
      | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      if (entry) {
        this.pending.delete(entry);
      }
    };

    let abort: (error: Error) => void = () => {};
    const result = new Promise<{ code: string; iss?: string }>((resolve, reject) => {
      abort = reject;
      entry = { expectedState, resolve, reject, cleanup };
      this.pending.add(entry);
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(copy.system.auth.timedOut));
      }, timeoutMs);
    });
    result.catch(() => {});

    return {
      ready: Promise.resolve(),
      result,
      close: cleanup,
      cancel: () => {
        cleanup();
        abort(new Error(copy.system.auth.cancelled));
      }
    };
  }

  handleCallback(requestUrl: URL): { status: number; html: string } {
    const state = requestUrl.searchParams.get('state');
    const matched = [...this.pending].find((candidate) => state && candidate.expectedState() === state);
    if (!matched) {
      return { status: 400, html: PAGE(copy.system.auth.page.failed, copy.system.auth.page.mismatchRetry, false) };
    }

    const oauthError = requestUrl.searchParams.get('error');
    const code = requestUrl.searchParams.get('code');
    matched.cleanup();

    if (oauthError || !code) {
      const detail = oauthError ? copy.system.auth.page.serverSaid(oauthError.replace(/[<>&]/g, '')) : copy.system.auth.page.noCode;
      matched.reject(new Error(oauthError ? copy.system.auth.refused(oauthError) : copy.system.auth.noCodeReturned));

      return { status: 400, html: PAGE(copy.system.auth.page.failed, detail, false) };
    }

    matched.resolve({ code, iss: requestUrl.searchParams.get('iss') ?? undefined });

    return { status: 200, html: PAGE(copy.system.auth.page.signedIn, copy.system.auth.page.close, true) };
  }
}

/**
 * Whether a server can be signed in to from the browser with nothing set up first: it names an authorization server that
 * registers apps by itself. A server that does not needs a token, or a client of the user's own.
 */
export async function offersSignIn(serverUrl: string): Promise<boolean> {
  try {
    const found = await Promise.race([
      discoverOAuthServerInfo(serverUrl),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out.')), DISCOVERY_TIMEOUT).unref())
    ]);
    const metadata = found.authorizationServerMetadata as { registration_endpoint?: string; client_id_metadata_document_supported?: boolean } | undefined;

    return !!(metadata?.registration_endpoint || metadata?.client_id_metadata_document_supported);
  } catch {
    return false;
  }
}
