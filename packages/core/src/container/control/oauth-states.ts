// Stateless interactive sign-ins (connector OAuth redirects and provider device-code flows) stored in PostgreSQL
// (`oauth_pending_states`) so any control-plane replica can complete, poll, or cancel a sign-in even if the replica that started it died.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { OAuthStore, PengyOAuthProvider, type McpAuth } from '../../agent/mcp/mcp-auth';
import { auth, type OAuthDiscoveryState } from '@modelcontextprotocol/client';
import { createBuiltinProviders, ProviderRegistry } from '../../agent/providers';
import { DeviceAuthError, pollDeviceTokenOnce, startDeviceAuth, type DeviceCodeFlowConfig } from '../../agent/providers/auth/device-code';
import type { ModelProvider } from '../../agent/providers/types';
import type { Cluster } from '../../cluster';
import type { AppDb } from '../../domains';
import { renderOAuthPage } from '../../oauth-page';
import { runAsOwner, runUnscoped } from '../../ownership';
import type { Cipher } from '../../settings';
import type { ProviderAuthState } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { UserDocuments } from './documents';
import { mutateUserSettings, openSettingsFromRows } from './user-settings';

const CONNECTOR_DONE_NOTICE = 'container:oauthConnectorDone';
const DEFAULT_REDIRECT_TTL_MS = 10 * 60_000;

export interface ConnectorRedirectPayload {
  serverUrl: string;
  callbackUrl: string;
  authConfig: Extract<McpAuth, { type: 'oauth' }>;
  verifier: string;
  discovery?: OAuthDiscoveryState;
}

interface ProviderDevicePayload {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
}

export interface OAuthPendingStatesParts {
  appDb: AppDb;
  documents: UserDocuments;
  cipher: Cipher;
  fetch: typeof fetch;
  contributedProviders: readonly ModelProvider[];
  sendToWindows: (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;
  cluster?: Cluster;
  now?: () => number;
}

const htmlPage = (title: string, body: string, isOk: boolean) => renderOAuthPage(title, body, isOk);

/**
 * Shared PostgreSQL store for pending connector OAuth callbacks and provider device-code flows.
 * Any control-plane replica can handle the callback, advance a device poll tick, or cancel a flow.
 */
export class OAuthPendingStates {
  private readonly now: () => number;
  private readonly waiters = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  private nextPoll?: NodeJS.Timeout;
  private isClosed = false;

  constructor(private readonly parts: OAuthPendingStatesParts) {
    this.now = parts.now ?? Date.now;
    parts.cluster?.onNotice(CONNECTOR_DONE_NOTICE, (body) => {
      const { state, isOk, message } = body as { state: string; isOk: boolean; message?: string };
      this.settleWaiter(state, isOk, message);
    });
  }

  private settleWaiter(state: string, isOk: boolean, message?: string): void {
    const waiter = this.waiters.get(state);
    if (!waiter) {
      return;
    }

    this.waiters.delete(state);
    if (isOk) {
      waiter.resolve();
    } else {
      waiter.reject(new Error(message ?? copy.system.auth.noCodeReturned));
    }
  }

  /** Saves a pending connector OAuth redirect flow in PostgreSQL so any replica can finish it. */
  async saveConnector({
    ownerId,
    connectorName,
    state,
    payload,
    ttlMs = DEFAULT_REDIRECT_TTL_MS
  }: {
    ownerId: string;
    connectorName: string;
    state: string;
    payload: ConnectorRedirectPayload;
    ttlMs?: number;
  }): Promise<void> {
    const now = this.now();
    const encrypted = this.parts.cipher.encrypt(JSON.stringify(payload));
    await runUnscoped(async () => {
      await this.parts.appDb
        .deleteFrom('oauth_pending_states')
        .where('owner_id', '=', ownerId)
        .where('kind', '=', 'connector')
        .where('target_id', '=', connectorName)
        .execute();
      await this.parts.appDb
        .insertInto('oauth_pending_states')
        .values({
          state,
          owner_id: ownerId,
          kind: 'connector',
          mode: 'redirect',
          target_id: connectorName,
          payload_encrypted: encrypted,
          interval_ms: 0,
          next_poll_at: 0,
          expires_at: now + ttlMs
        })
        .execute();
    });
  }

  /** Waits on the originating replica until any replica finishes or cancels the connector OAuth flow. */
  waitForConnector(expectedState: () => string, timeoutMs = 5 * 60_000) {
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    let abort: (error: Error) => void = () => undefined;

    const cleanup = () => {
      clearTimeout(timer);
      const state = expectedState();
      if (state) {
        this.waiters.delete(state);
      }
    };

    const result = new Promise<{ code: string; iss?: string; alreadyExchanged?: true }>((resolve, reject) => {
      const done = (error?: Error) => {
        if (settled) {
          return;
        }

        settled = true;
        cleanup();
        if (error) {
          reject(error);
        } else {
          resolve({ code: '', alreadyExchanged: true });
        }
      };

      abort = (error) => done(error);
      const register = (state: string) => {
        this.waiters.set(state, { resolve: () => done(), reject: (error) => done(error) });
      };

      // The state is generated lazily by the SDK during `auth(provider, ...)`; poll briefly until it is set.
      const attach = setInterval(() => {
        const state = expectedState();
        if (state) {
          clearInterval(attach);
          if (!settled) {
            register(state);
          }
        }
      }, 10);
      attach.unref();

      timer = setTimeout(() => {
        clearInterval(attach);
        done(new Error(copy.system.auth.timedOut));
      }, timeoutMs);
      timer.unref();
    });
    result.catch(() => undefined);

    return {
      ready: Promise.resolve(),
      result,
      close: cleanup,
      cancel: () => abort(new Error(copy.system.auth.cancelled))
    };
  }

  /** Cancels any pending connector OAuth row for this user and connector across all replicas. */
  async cancelConnector(ownerId: string, connectorName: string): Promise<void> {
    const deleted = await runUnscoped(() =>
      this.parts.appDb
        .deleteFrom('oauth_pending_states')
        .where('owner_id', '=', ownerId)
        .where('kind', '=', 'connector')
        .where('target_id', '=', connectorName)
        .returning('state')
        .execute()
    );
    for (const row of deleted) {
      this.announceConnectorDone(row.state, false, copy.system.auth.cancelled);
    }
  }

  /**
   * Handles `GET /oauth/connectors/callback` on ANY control-plane replica: atomically consumes the pending state row,
   * exchanges the authorization code for tokens, persists them in `user_documents`, and wakes any waiting caller.
   */
  async finishConnector(address: URL): Promise<{ status: number; html: string }> {
    const state = address.searchParams.get('state');
    if (!state) {
      return { status: 400, html: htmlPage(copy.system.auth.page.failed, copy.system.auth.page.mismatchRetry, false) };
    }

    const row = await runUnscoped(() =>
      this.parts.appDb
        .deleteFrom('oauth_pending_states')
        .where('state', '=', state)
        .where('kind', '=', 'connector')
        .where('mode', '=', 'redirect')
        .returningAll()
        .executeTakeFirst()
    );
    if (!row || Number(row.expires_at) <= this.now()) {
      return { status: 400, html: htmlPage(copy.system.auth.page.failed, copy.system.auth.page.mismatchRetry, false) };
    }

    const oauthError = address.searchParams.get('error');
    const code = address.searchParams.get('code');
    if (oauthError || !code) {
      const detail = oauthError ? copy.system.auth.page.serverSaid(oauthError.replace(/[<>&]/g, '')) : copy.system.auth.page.noCode;
      const message = oauthError ? copy.system.auth.refused(oauthError) : copy.system.auth.noCodeReturned;
      this.announceConnectorDone(state, false, message);

      return { status: 400, html: htmlPage(copy.system.auth.page.failed, detail, false) };
    }

    const payload = JSON.parse(this.parts.cipher.decrypt(row.payload_encrypted)) as ConnectorRedirectPayload;
    const iss = address.searchParams.get('iss') ?? undefined;
    try {
      await this.exchangeConnectorCode({ ownerId: row.owner_id, connectorName: row.target_id, payload, code, iss });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.announceConnectorDone(state, false, message);

      return { status: 502, html: htmlPage(copy.system.auth.page.failed, message.replace(/[<>&]/g, ''), false) };
    }

    this.announceConnectorDone(state, true);

    return { status: 200, html: htmlPage(copy.system.auth.page.signedIn, copy.system.auth.page.close, true) };
  }

  private async exchangeConnectorCode({
    ownerId,
    connectorName,
    payload,
    code,
    iss
  }: {
    ownerId: string;
    connectorName: string;
    payload: ConnectorRedirectPayload;
    code: string;
    iss: string | undefined;
  }): Promise<void> {
    const { documents, cipher, fetch: fetchFn } = this.parts;
    // Read current client info directly from the single field row, run the network token exchange outside any DB lock, then persist atomically.
    const existing = (await documents.getField<{ clientInfo?: unknown; tokens?: unknown }>(ownerId, 'mcp-oauth.json', connectorName)) ?? {};
    let current = { ...existing };
    const store = new (class extends OAuthStore {
      override reload(): void {}

      override get(name: string) {
        return name === connectorName ? current : {};
      }

      override set(name: string, patch: { clientInfo?: unknown; tokens?: unknown }) {
        if (name === connectorName) {
          current = { ...current, ...patch };
        }
      }

      override clear(name: string) {
        if (name === connectorName) {
          current = {};
        }
      }

      override clearTokens(name: string) {
        if (name === connectorName) {
          const { tokens: _cleared, ...rest } = current;
          current = rest;
        }
      }
    })('', cipher);
    const provider = new PengyOAuthProvider(connectorName, payload.authConfig, {
      store,
      open: () => undefined,
      callbackUrl: payload.callbackUrl
    });
    provider.saveCodeVerifier(payload.verifier);
    if (payload.discovery) {
      provider.saveDiscoveryState(payload.discovery);
    }

    const outcome = await auth(provider, {
      serverUrl: payload.serverUrl,
      authorizationCode: code,
      iss,
      scope: payload.authConfig.scope,
      fetchFn
    });
    if (outcome !== 'AUTHORIZED') {
      throw new Error(copy.system.connectors.incomplete);
    }

    await documents.putField(ownerId, 'mcp-oauth.json', connectorName, current);
  }

  private announceConnectorDone(state: string, isOk: boolean, message?: string): void {
    this.settleWaiter(state, isOk, message);
    this.parts.cluster?.publishNotice(CONNECTOR_DONE_NOTICE, { state, isOk, ...(message ? { message } : {}) });
  }

  /** Starts an RFC 8628 device-code sign-in for a provider, persisted in PostgreSQL so any replica can poll or cancel it. */
  async startProviderDeviceAuth(ownerId: string, providerId: string, config: DeviceCodeFlowConfig): Promise<ProviderAuthState> {
    const authData = await startDeviceAuth(config, this.parts.fetch, this.now());
    const now = this.now();
    const state = randomUUID();
    const payload: ProviderDevicePayload = {
      deviceCode: authData.deviceCode,
      userCode: authData.userCode,
      verificationUri: authData.verificationUri,
      ...(authData.verificationUriComplete ? { verificationUriComplete: authData.verificationUriComplete } : {})
    };
    const encrypted = this.parts.cipher.encrypt(JSON.stringify(payload));
    await runUnscoped(async () => {
      await this.parts.appDb
        .deleteFrom('oauth_pending_states')
        .where('owner_id', '=', ownerId)
        .where('kind', '=', 'provider')
        .where('target_id', '=', providerId)
        .execute();
      await this.parts.appDb
        .insertInto('oauth_pending_states')
        .values({
          state,
          owner_id: ownerId,
          kind: 'provider',
          mode: 'device',
          target_id: providerId,
          payload_encrypted: encrypted,
          interval_ms: authData.intervalMs,
          next_poll_at: now + authData.intervalMs,
          expires_at: authData.expiresAt
        })
        .execute();
    });

    const pending: ProviderAuthState = {
      providerId,
      status: 'pending',
      userCode: authData.userCode,
      verificationUri: authData.verificationUri,
      ...(authData.verificationUriComplete ? { verificationUriComplete: authData.verificationUriComplete } : {}),
      expiresAt: authData.expiresAt
    };
    this.parts.sendToWindows(ownerId, null, 'providers:authState', pending);
    this.scheduleSweep(authData.intervalMs);

    return pending;
  }

  /** Stops any scheduled local poll timer on server shutdown. */
  close(): void {
    this.isClosed = true;
    clearTimeout(this.nextPoll);
    this.nextPoll = undefined;
  }

  private scheduleSweep(delayMs: number): void {
    if (this.isClosed || this.parts.now) {
      return;
    }

    clearTimeout(this.nextPoll);
    this.nextPoll = setTimeout(
      () => {
        this.nextPoll = undefined;
        void this.sweep().catch((error: unknown) => console.warn('[oauth] Sweep failed:', error));
      },
      Math.max(delayMs, 10)
    );
    this.nextPoll.unref();
  }

  /** Cancels a pending provider sign-in across all replicas. */
  async cancelProviderAuth(ownerId: string, providerId: string): Promise<boolean> {
    const deleted = await runUnscoped(() =>
      this.parts.appDb
        .deleteFrom('oauth_pending_states')
        .where('owner_id', '=', ownerId)
        .where('kind', '=', 'provider')
        .where('target_id', '=', providerId)
        .executeTakeFirst()
    );
    if (Number(deleted.numDeletedRows) > 0) {
      this.parts.sendToWindows(ownerId, null, 'providers:authState', { providerId, status: 'idle' } satisfies ProviderAuthState);

      return true;
    }

    return false;
  }

  /**
   * Advances due provider device-code flows and cleans up expired OAuth states.
   * Safe to run concurrently on every control-plane replica: claiming a due row atomically bumps `next_poll_at` before any HTTP call.
   */
  async sweep(): Promise<void> {
    const now = this.now();
    const expired = await runUnscoped(() =>
      this.parts.appDb.deleteFrom('oauth_pending_states').where('expires_at', '<=', now).returning(['owner_id', 'kind', 'mode', 'target_id']).execute()
    );
    for (const row of expired) {
      if (row.kind === 'provider' && row.mode === 'device') {
        this.parts.sendToWindows(row.owner_id, null, 'providers:authState', {
          providerId: row.target_id,
          status: 'error',
          message: copy.system.auth.expired
        } satisfies ProviderAuthState);
      }
    }

    const due = await runUnscoped(() =>
      this.parts.appDb
        .updateTable('oauth_pending_states')
        .set({ next_poll_at: sql<number>`cast(${now} as bigint) + interval_ms` })
        .where('mode', '=', 'device')
        .where('next_poll_at', '<=', now)
        .returningAll()
        .execute()
    );
    for (const row of due) {
      await this.pollDeviceRow(row);
    }
  }

  private providerFor(providerId: string): ModelProvider | undefined {
    return [...createBuiltinProviders(), ...this.parts.contributedProviders].find((provider) => provider.meta.id === providerId);
  }

  private async pollDeviceRow(row: { state: string; owner_id: string; target_id: string; payload_encrypted: string; interval_ms: number }): Promise<void> {
    const provider = this.providerFor(row.target_id);
    const config = provider?.deviceCodeFlow;
    if (!config) {
      await this.deleteState(row.state);

      return;
    }

    const payload = JSON.parse(this.parts.cipher.decrypt(row.payload_encrypted)) as ProviderDevicePayload;
    try {
      const step = await pollDeviceTokenOnce(config, payload.deviceCode, { fetch: this.parts.fetch, now: this.now });
      if (step.status === 'pending') {
        const nextInterval = step.slowDown ? Number(row.interval_ms) + 5_000 : Number(row.interval_ms);
        if (step.slowDown) {
          await runUnscoped(() =>
            this.parts.appDb
              .updateTable('oauth_pending_states')
              .set({ interval_ms: nextInterval, next_poll_at: this.now() + nextInterval })
              .where('state', '=', row.state)
              .execute()
          );
        }

        this.scheduleSweep(nextInterval);

        return;
      }

      const deleted = await this.deleteState(row.state);
      if (!deleted) {
        return;
      }

      const tokens = step.tokens;
      await mutateUserSettings(
        { documents: this.parts.documents, ownerId: row.owner_id, cipher: this.parts.cipher, contributed: this.parts.contributedProviders },
        (settings) => {
          settings.setCredential(row.target_id, {
            kind: 'oauth',
            accessToken: tokens.accessToken,
            ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
            ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
            ...(tokens.scope ? { scope: tokens.scope } : {}),
            ...(tokens.account ? { account: tokens.account } : {}),
            ...(tokens.clientId ? { clientId: tokens.clientId } : {})
          });
        }
      );

      // Best-effort model discovery after saving the credential.
      try {
        const rows = await this.parts.documents.rows(row.owner_id);
        const readSettings = openSettingsFromRows(rows, this.parts.cipher, this.parts.contributedProviders);
        const registry = new ProviderRegistry(readSettings, {
          providers: [...createBuiltinProviders(), ...this.parts.contributedProviders],
          fetch: this.parts.fetch
        });
        const entries = await runAsOwner(row.owner_id, () => registry.listModels(row.target_id, { apiKey: tokens.accessToken }));
        registry.dispose();
        await mutateUserSettings(
          { documents: this.parts.documents, ownerId: row.owner_id, cipher: this.parts.cipher, contributed: this.parts.contributedProviders },
          (settings) => {
            settings.setProviderModels(row.target_id, entries);
          }
        );
      } catch {
        // Credential is already saved; model list retries on next load.
      }

      this.parts.sendToWindows(row.owner_id, null, 'providers:authState', {
        providerId: row.target_id,
        status: 'authorized'
      } satisfies ProviderAuthState);
    } catch (error) {
      await this.deleteState(row.state);
      const message = error instanceof DeviceAuthError ? error.message : String(error);
      this.parts.sendToWindows(row.owner_id, null, 'providers:authState', {
        providerId: row.target_id,
        status: 'error',
        message
      } satisfies ProviderAuthState);
    }
  }

  private async deleteState(state: string): Promise<boolean> {
    const deleted = await runUnscoped(() => this.parts.appDb.deleteFrom('oauth_pending_states').where('state', '=', state).executeTakeFirst());

    return Number(deleted.numDeletedRows) > 0;
  }
}
