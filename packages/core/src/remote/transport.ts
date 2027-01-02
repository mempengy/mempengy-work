import { randomUUID } from 'node:crypto';
import { accountIdentity, type AccountIdentity } from '@mempengy/shared/account-identity';
import WebSocket from 'ws';
import { BINARY_RETURN_CHANNELS, decodeRpcValue, encodeRpcValue, type EventFrame, type RpcRequest, type RpcResponse } from '@mempengy/shared/transport';
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';
import { remoteOrigin } from './hosts';
import { cloudFetch } from './cloud-fetch';
import { discoverRemoteHost } from './pair';

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
const DEFAULT_RETRY_DELAYS_MS = [300, 1000] as const;
const DEFAULT_DISCONNECT_GRACE_MS = 2500;
const DEFAULT_INITIAL_RECONNECT_MS = 500;

const RETRYABLE_SUFFIXES = [':list', ':get', ':getBytes', ':state', ':read', ':snapshot', ':attach', ':status', ':history', ':search', ':load'];

/** Safe read/idempotent RPC channels that can be retried automatically on transient blips. */
export function isRetryableChannel(channel: string): boolean {
  return RETRYABLE_SUFFIXES.some((suffix) => channel.endsWith(suffix)) || channel.startsWith('usage:');
}

function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return error.name !== 'AbortError' && error.name !== 'TimeoutError';
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export interface RemoteTransportOptions {
  retryDelaysMs?: readonly number[];
  disconnectGraceMs?: number;
  initialReconnectDelayMs?: number;
}

/** Main-process transport for one server. Credentials are sent in headers, never in the renderer or URL. */
export class RemoteTransport {
  private readonly baseUrl: string;
  private readonly clientId = randomUUID();
  private readonly listeners = new Map<EventChannel, Set<(value: unknown) => void>>();
  private retryDelaysMs: readonly number[];
  private disconnectGraceMs: number;
  private initialReconnectDelayMs: number;
  private socket?: WebSocket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private disconnectGraceTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private hasConnectedOnce = false;
  private attempts = 0;
  private ready?: Promise<void>;

  constructor(
    url: string,
    private readonly credential: () => string | undefined,
    private readonly onStatus: (status: 'connected' | 'disconnected' | 'sign-in-required') => void = () => undefined,
    private readonly onEvent: (channel: EventChannel, payload: unknown) => void = () => undefined
  ) {
    this.baseUrl = remoteOrigin(url);
    this.retryDelaysMs = DEFAULT_RETRY_DELAYS_MS;
    this.disconnectGraceMs = DEFAULT_DISCONNECT_GRACE_MS;
    this.initialReconnectDelayMs = DEFAULT_INITIAL_RECONNECT_MS;
  }

  /** Overrides retry and reconnect timing (primarily for fast deterministic tests). */
  configure(options: RemoteTransportOptions): this {
    if (options.retryDelaysMs !== undefined) {
      this.retryDelaysMs = options.retryDelaysMs;
    }

    if (options.disconnectGraceMs !== undefined) {
      this.disconnectGraceMs = options.disconnectGraceMs;
    }

    if (options.initialReconnectDelayMs !== undefined) {
      this.initialReconnectDelayMs = options.initialReconnectDelayMs;
    }

    return this;
  }

  private clearDisconnectGrace(): void {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = undefined;
    }
  }

  private scheduleReconnect(): void {
    const isFirstDrop = this.hasConnectedOnce && this.attempts === 0 && this.disconnectGraceMs > 0;
    if (isFirstDrop) {
      this.clearDisconnectGrace();
      this.disconnectGraceTimer = setTimeout(() => {
        this.disconnectGraceTimer = undefined;
        if (!this.closed && this.socket?.readyState !== WebSocket.OPEN) {
          this.onStatus('disconnected');
        }
      }, this.disconnectGraceMs);
      this.disconnectGraceTimer.unref?.();
    } else {
      this.clearDisconnectGrace();
      this.onStatus('disconnected');
    }

    const delay = this.attempts === 0 ? this.initialReconnectDelayMs : Math.min(15000, 1000 * 2 ** (this.attempts - 1));
    this.attempts++;
    this.reconnectTimer = setTimeout(() => void this.connect().catch(() => undefined), delay);
    this.reconnectTimer.unref?.();
  }

  private authHeaders(): Record<string, string> {
    const token = this.credential();
    if (!token) {
      this.onStatus('sign-in-required');
      throw new Error('Sign in to this cloud to continue');
    }

    return { authorization: `Bearer ${token}`, 'x-pengy-client-id': this.clientId };
  }

  /** The current account's public identity, without exposing its credential. */
  async account(): Promise<AccountIdentity | undefined> {
    const response = await cloudFetch(`${this.baseUrl}/api/auth/session`, {
      headers: this.authHeaders(),
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
      return undefined;
    }

    const session = (await response.json()) as { authenticated?: unknown; displayName?: unknown; account?: unknown };

    if (session.authenticated !== true) {
      return undefined;
    }

    return accountIdentity(session.account) ?? accountIdentity({ name: session.displayName });
  }

  connect(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('Remote transport is closed'));
    }

    if (this.ready) {
      return this.ready;
    }

    const endpoint = new URL('/api/events', this.baseUrl);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    endpoint.searchParams.set('clientId', this.clientId);
    const socket = new WebSocket(endpoint, { headers: this.authHeaders(), handshakeTimeout: 10000 });
    this.socket = socket;
    this.ready = new Promise<void>((resolve, reject) => {
      let opened = false;
      let authRejected = false;
      socket.once('open', () => {
        opened = true;
        this.hasConnectedOnce = true;
        this.attempts = 0;
        this.clearDisconnectGrace();
        this.onStatus('connected');
        resolve();
      });
      socket.on('message', (message) => {
        try {
          const frame = JSON.parse(message.toString()) as EventFrame;
          this.onEvent(frame.channel, decodeRpcValue(frame.payload));
          for (const listener of this.listeners.get(frame.channel) ?? []) {
            listener(decodeRpcValue(frame.payload));
          }
        } catch {
          // Ignore invalid event frames without affecting other hosts.
        }
      });
      socket.once('unexpected-response', (_request, response) => {
        if (response.statusCode === 401) {
          authRejected = true;
          this.onStatus('sign-in-required');
        }

        response.resume();
        socket.terminate();
      });
      socket.once('error', () => {
        if (!opened) {
          reject(new Error('Could not connect to cloud'));
        }
      });
      socket.once('close', (code) => {
        if (!opened) {
          reject(new Error('Could not connect to cloud'));
        }

        if (this.socket !== socket) {
          return;
        }

        this.socket = undefined;
        this.ready = undefined;
        if (!this.closed && code === 1008) {
          this.onStatus('sign-in-required');

          return;
        }

        if (!this.closed && !authRejected) {
          this.scheduleReconnect();
        }
      });
    });

    return this.ready;
  }

  on<Channel extends EventChannel>(channel: Channel, listener: (payload: IpcEvents[Channel]) => void): () => void {
    let listeners = this.listeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(channel, listeners);
    }

    listeners.add(listener as (value: unknown) => void);

    return () => listeners.delete(listener as (value: unknown) => void);
  }

  /** Connects, and attaches to the chats' events, which a cloud needs before it will take a sign-in. */
  async ensureSession(): Promise<unknown> {
    await this.connect();

    return this.invoke('chat:attach');
  }

  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    return this.call(channel, args);
  }

  /** A call that can also carry the key lent for its turn: it goes beside the arguments, once, and is kept nowhere here. */
  async call(channel: string, args: unknown[], lend?: ModelLend): Promise<unknown> {
    if (channel === 'chat:attach') {
      await this.connect();
    }

    if (lend) {
      await this.assertKeyMayTravel();
    }

    const prepared = await Promise.all(
      args.map(async (arg) => {
        if (!(arg instanceof Uint8Array)) {
          return encodeRpcValue(arg);
        }

        const response = await cloudFetch(`${this.baseUrl}/api/blobs`, {
          method: 'PUT',
          redirect: 'error',
          headers: { ...this.authHeaders(), 'content-type': 'application/octet-stream' },
          body: arg as unknown as BodyInit
        });
        if (response.status === 401) {
          this.onStatus('sign-in-required');
          throw new Error('Sign in to this cloud to continue');
        }

        if (!response.ok) {
          throw new Error(`Cloud upload failed (${response.status})`);
        }

        const result = (await response.json()) as { ok: boolean; blobKey?: string };
        if (!result.ok || !result.blobKey) {
          throw new Error('Cloud upload failed');
        }

        return { __pengyBlobKey: result.blobKey };
      })
    );
    const binary = BINARY_RETURN_CHANNELS.has(channel);
    const response = await this.postRpc(channel, binary, JSON.stringify({ channel, args: prepared, ...(lend ? { lend } : {}) } satisfies RpcRequest));
    if (response.status === 401) {
      this.onStatus('sign-in-required');
      throw new Error('Sign in to this cloud to continue');
    }

    if (binary && response.status === 204) {
      return null;
    }

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      const detail = typeof body?.error === 'string' && body.error ? `: ${body.error}` : '';
      throw new Error(`Cloud request failed (${response.status})${detail}`);
    }

    if (binary) {
      return new Uint8Array(await response.arrayBuffer());
    }

    const result = (await response.json()) as RpcResponse;
    if (!result.ok) {
      throw new Error(result.error);
    }

    return decodeRpcValue(result.result);
  }

  private async postRpc(channel: string, binary: boolean, body: string): Promise<Response> {
    const endpoint = `${this.baseUrl}/api/rpc${binary ? '/binary' : ''}`;
    const timeoutMs = channel === 'mcp:signin' ? 310000 : 120000;
    const maxAttempts = isRetryableChannel(channel) ? 1 + this.retryDelaysMs.length : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const hasRetry = attempt < maxAttempts - 1 && !this.closed;
      try {
        const response = await cloudFetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers: { ...this.authHeaders(), 'content-type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body
        });
        if (TRANSIENT_HTTP_STATUSES.has(response.status) && hasRetry) {
          await wait(this.retryDelaysMs[attempt]);
          continue;
        }

        return response;
      } catch (error) {
        if (!hasRetry || !isTransientNetworkError(error)) {
          throw error;
        }

        await wait(this.retryDelaysMs[attempt]);
      }
    }

    throw new Error('Cloud request failed');
  }

  /** A key may go to a cloud over HTTPS, or over HTTP only where the server says it allows that, checked live each time. */
  private async assertKeyMayTravel() {
    if (!this.baseUrl.startsWith('http:')) {
      return;
    }

    const { capabilities } = await discoverRemoteHost(this.baseUrl);
    if (!capabilities.includes('byokHttp')) {
      throw new Error('Sending your key requires HTTPS unless the server enables HTTP key sharing.');
    }
  }

  /** Opens a binary WebSocket tunnel leg to a listening port inside the user's cloud container. */
  openTunnelSocket(threadId: string, port: number): WebSocket {
    const endpoint = new URL(`/api/tunnels/${encodeURIComponent(threadId)}/${port}`, this.baseUrl);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';

    return new WebSocket(endpoint, { headers: this.authHeaders(), handshakeTimeout: 10000 });
  }

  /** Opens the Desktop client-bridge WebSocket keyed by this transport's stable `clientId`. */
  openClientBridgeSocket(): WebSocket {
    const endpoint = new URL('/api/client-bridge', this.baseUrl);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    endpoint.searchParams.set('clientId', this.clientId);

    return new WebSocket(endpoint, { headers: this.authHeaders(), handshakeTimeout: 10000 });
  }

  async signOut(): Promise<void> {
    await cloudFetch(`${this.baseUrl}/api/auth/logout`, {
      method: 'POST',
      redirect: 'error',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(5000)
    });
  }

  close(): void {
    this.closed = true;
    this.clearDisconnectGrace();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    this.socket?.close();
    this.listeners.clear();
  }
}
