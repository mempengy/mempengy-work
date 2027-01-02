// The accounts people signed in to git servers with. Each belongs to one owner and one server, and its secret is encrypted at rest. An
// account on a server that is no longer there (its admin entry or the person's server was removed) is left out until the server is back.
import { randomUUID } from 'node:crypto';
import type { GitAccountInfo, GitAuthMethod } from '@mempengy/shared/git-hosting/types';
import type { AppDb } from '../domains';
import { runUnscoped } from '../ownership';
import type { Cipher } from '../settings/secrets';
import { bestMatch } from '../git-match';
import type { GitServerDirectory, ResolvedServer } from './directory';

export interface GitAccountInput {
  serverId: string;
  label: string;
  method: GitAuthMethod;
  username?: string;
  secret: string;
  refreshToken?: string;
  expiresAt?: number | null;
  clientId?: string;
  identity?: string;
  scopes?: string;
  pathPrefix?: string;
  isAutoApproved?: boolean;
}

export interface GitAccountPatch {
  label?: string;
  method?: GitAuthMethod;
  username?: string;
  secret?: string;
  refreshToken?: string;
  expiresAt?: number | null;
  clientId?: string;
  identity?: string;
  scopes?: string;
  pathPrefix?: string;
  isAutoApproved?: boolean;
  needsSignIn?: boolean;
}

/** An account with what only the core may read: for sign-in renewal and requests to its own server. Never sent anywhere. */
export interface StoredGitAccount {
  account: GitAccountInfo;
  resolved: ResolvedServer;
  secret: string;
  refreshToken: string;
  expiresAt: number | null;
  clientId: string;
}

/** One request that went to a git server with an account, or was stopped before. Never holds the secret or the query string. */
export interface GitUse {
  ownerId: string;
  accountId: string | null;
  /** Null when no chat asked: a feature fetching for the person. */
  chatId: string | null;
  host: string;
  method: string;
  path: string;
  /** `sent`: went upstream with the account. `anonymous`: no account applies. Otherwise why it was stopped. */
  outcome: 'sent' | 'anonymous' | 'needs-approval' | 'rate-limited' | 'rejected' | 'failed';
  status: number | null;
}

/** One line of what an account was used for. */
export interface GitUseView {
  accountId: string;
  chatId: string;
  host: string;
  method: string;
  path: string;
  outcome: string;
  status: number | null;
  at: number;
}

const MAX_SECRET_LENGTH = 4096;
const USE_RETENTION_MS = 30 * 86_400_000;
const NO_KEY = 'This server has no encryption key set, so it cannot keep a secret safely. Set PENGY_SECRET_KEY.';

/** What a view of an account is read from. */
interface AccountRow {
  id: string;
  label: string;
  method: string;
  username: string;
  identity: string;
  scopes: string;
  path_prefix: string;
  auto_approve: number | boolean;
  needs_sign_in: number | boolean;
  created_at: number;
}

/** `/Acme`, `acme/` and `acme` are all `acme/`; `acme/app` stays `acme/app`. Empty means every path. */
export function normalizePathPrefix(text: string | undefined): string {
  const trimmed = (text ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/\.git$/, '');
  if (!trimmed || trimmed === '*') {
    return '';
  }

  const prefix = trimmed.replace(/\/\*$/, '').replace(/\/+$/, '');
  if (!/^[a-z0-9._~/-]+$/.test(prefix) || prefix.length > 190) {
    throw new Error('Write the path as an owner or a repository, such as acme or acme/app.');
  }

  return prefix.includes('/') ? prefix : `${prefix}/`;
}

function checkedSecret(raw: string): string {
  const secret = raw.trim();
  if (!secret || secret.length > MAX_SECRET_LENGTH || /[\r\n]/.test(secret)) {
    throw new Error('Paste the token or password on one line.');
  }

  return secret;
}

function checkedLabel(raw: string): string {
  const label = raw.trim();
  if (!label || label.length > 80) {
    throw new Error('Give the account a name of up to 80 characters.');
  }

  return label;
}

function checkedUsername(raw: string | undefined): string {
  const username = (raw ?? '').trim();
  if (!username || /[\r\n:]/.test(username)) {
    throw new Error('A user name and password account needs a user name.');
  }

  return username;
}

export class GitAccounts {
  constructor(
    private readonly db: AppDb,
    private readonly cipher: Cipher,
    private readonly directory: GitServerDirectory
  ) {}

  /** Whether secrets can be kept safely here. Without it nothing is stored. */
  canStore(): boolean {
    return this.cipher.available();
  }

  async list(ownerId: string): Promise<GitAccountInfo[]> {
    const [rows, servers] = await Promise.all([this.rows(ownerId), this.directory.list(ownerId)]);

    return rows.flatMap((row) => {
      const targetId = this.directory.canonicalId(row.server_id);
      const resolved = servers.find((candidate) => candidate.server.id === targetId);

      return resolved ? [viewOf(row, resolved)] : [];
    });
  }

  async get(ownerId: string, id: string): Promise<GitAccountInfo | null> {
    return (await this.stored(ownerId, id))?.account ?? null;
  }

  async stored(ownerId: string, id: string): Promise<StoredGitAccount | null> {
    const row = await runUnscoped(() => this.db.selectFrom('git_accounts').selectAll().where('id', '=', id).where('owner_id', '=', ownerId).executeTakeFirst());
    const resolved = row ? await this.directory.get(ownerId, row.server_id) : undefined;
    if (!row || !resolved) {
      return null;
    }

    return {
      account: viewOf(row, resolved),
      resolved,
      secret: this.cipher.decrypt(row.secret),
      refreshToken: row.refresh_token ? this.cipher.decrypt(row.refresh_token) : '',
      expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
      clientId: row.client_id
    };
  }

  async add(ownerId: string, input: GitAccountInput): Promise<GitAccountInfo> {
    if (!this.canStore()) {
      throw new Error(NO_KEY);
    }

    const resolved = await this.directory.get(ownerId, input.serverId);
    if (!resolved) {
      throw new Error('That git server is not here.');
    }

    const row = {
      id: randomUUID(),
      owner_id: ownerId,
      server_id: resolved.server.id,
      label: checkedLabel(input.label),
      method: input.method,
      username: input.method === 'password' ? checkedUsername(input.username) : '',
      secret: this.cipher.encrypt(checkedSecret(input.secret)),
      refresh_token: input.refreshToken ? this.cipher.encrypt(input.refreshToken) : '',
      expires_at: input.expiresAt ?? null,
      client_id: (input.clientId ?? '').trim().slice(0, 190),
      identity: (input.identity ?? '').trim().slice(0, 190),
      scopes: (input.scopes ?? '').trim().slice(0, 500),
      path_prefix: normalizePathPrefix(input.pathPrefix),
      auto_approve: input.isAutoApproved ? 1 : 0,
      needs_sign_in: 0,
      created_at: Date.now()
    };
    await runUnscoped(() => this.db.insertInto('git_accounts').values(row).execute());

    return viewOf(row, resolved);
  }

  async update(ownerId: string, id: string, patch: GitAccountPatch): Promise<GitAccountInfo | null> {
    const existing = await this.get(ownerId, id);
    if (!existing) {
      return null;
    }

    const values: Record<string, unknown> = {};
    if (patch.label !== undefined) {
      values.label = checkedLabel(patch.label);
    }

    if (patch.method !== undefined) {
      values.method = patch.method;
    }

    if (patch.username !== undefined && existing.method === 'password') {
      values.username = checkedUsername(patch.username);
    }

    if (patch.secret !== undefined) {
      if (!this.canStore()) {
        throw new Error(NO_KEY);
      }

      values.secret = this.cipher.encrypt(checkedSecret(patch.secret));
      values.needs_sign_in = 0;
    }

    if (patch.refreshToken !== undefined) {
      values.refresh_token = patch.refreshToken ? this.cipher.encrypt(patch.refreshToken) : '';
    }

    if (patch.expiresAt !== undefined) {
      values.expires_at = patch.expiresAt;
    }

    if (patch.clientId !== undefined) {
      values.client_id = patch.clientId.trim().slice(0, 190);
    }

    if (patch.identity !== undefined) {
      values.identity = patch.identity.trim().slice(0, 190);
    }

    if (patch.scopes !== undefined) {
      values.scopes = patch.scopes.trim().slice(0, 500);
    }

    if (patch.pathPrefix !== undefined) {
      values.path_prefix = normalizePathPrefix(patch.pathPrefix);
    }

    if (patch.isAutoApproved !== undefined) {
      values.auto_approve = patch.isAutoApproved ? 1 : 0;
    }

    if (patch.needsSignIn !== undefined) {
      values.needs_sign_in = patch.needsSignIn ? 1 : 0;
    }

    if (Object.keys(values).length > 0) {
      await runUnscoped(() => this.db.updateTable('git_accounts').set(values).where('id', '=', id).where('owner_id', '=', ownerId).execute());
    }

    return this.get(ownerId, id);
  }

  async remove(ownerId: string, id: string): Promise<boolean> {
    const result = await runUnscoped(() => this.db.deleteFrom('git_accounts').where('id', '=', id).where('owner_id', '=', ownerId).executeTakeFirst());

    return Number(result.numDeletedRows) > 0;
  }

  /** The accounts on a server, when the person removes the server. */
  async removeOnServer(ownerId: string, serverId: string): Promise<void> {
    await runUnscoped(() => this.db.deleteFrom('git_accounts').where('server_id', '=', serverId).where('owner_id', '=', ownerId).execute());
  }

  /** The host refused the secret: say so, so the person is asked to sign in again instead of the old one being sent. Never fails. */
  async markNeedsSignIn(ownerId: string, id: string): Promise<void> {
    try {
      await runUnscoped(() => this.db.updateTable('git_accounts').set({ needs_sign_in: 1 }).where('id', '=', id).where('owner_id', '=', ownerId).execute());
    } catch (error) {
      console.warn('[git] Could not mark an account as refused:', error);
    }
  }

  /** Whether anyone has an account that works: whether commands on this machine need the proxy at all. */
  async hasAny(): Promise<boolean> {
    const row = await runUnscoped(() => this.db.selectFrom('git_accounts').select('id').where('needs_sign_in', '=', 0).limit(1).executeTakeFirst());

    return !!row;
  }

  /** The account for a request to a host and path: the one with the longest matching prefix, not one that needs a new sign-in. */
  async find(ownerId: string, host: string, requestPath: string): Promise<GitAccountInfo | null> {
    const all = await this.list(ownerId);
    const matched = await this.directory.forRequest(ownerId, host, requestPath);
    if (matched) {
      const onServer = all.filter((account) => account.serverId === matched.resolved.server.id);

      return bestMatch(onServer, matched.resolved.server.host, matched.relativePath);
    }

    return bestMatch(all, host, requestPath);
  }

  /** The hosts the person has a working account for: server hosts plus their API origins, so egress intercepts both git and API CLI calls. */
  async hostsOf(ownerId: string): Promise<string[]> {
    const [all, servers] = await Promise.all([this.list(ownerId), this.directory.list(ownerId)]);
    const workingServerIds = new Set(all.filter((account) => !account.needsSignIn).map((account) => account.serverId));
    const hosts = new Set<string>();
    for (const resolved of servers) {
      if (!workingServerIds.has(resolved.server.id)) {
        continue;
      }

      hosts.add(resolved.server.host);
      for (const origin of resolved.provider.transport.apiOrigins(resolved.server)) {
        try {
          hosts.add(new URL(origin).hostname.toLowerCase());
        } catch {
          // ignore malformed origin
        }
      }
    }

    return [...hosts];
  }

  /** Keeps a record of one use. A failure to write it never stops the request: the record is for the person, not for the host. */
  async recordUse(use: GitUse): Promise<void> {
    try {
      await runUnscoped(() =>
        this.db
          .insertInto('git_account_uses')
          .values({
            id: randomUUID(),
            owner_id: use.ownerId,
            account_id: use.accountId ?? '',
            chat_id: use.chatId ?? '',
            host: use.host,
            method: use.method,
            path: use.path.slice(0, 512),
            outcome: use.outcome,
            status: use.status,
            created_at: Date.now()
          })
          .execute()
      );
      if (Math.random() < 0.01) {
        await runUnscoped(() =>
          this.db
            .deleteFrom('git_account_uses')
            .where('created_at', '<', Date.now() - USE_RETENTION_MS)
            .execute()
        );
      }
    } catch {
      // not recorded
    }
  }

  /** What this owner's accounts were last used for, newest first. */
  async recentUses(ownerId: string, limit = 50): Promise<GitUseView[]> {
    const rows = await runUnscoped(() =>
      this.db.selectFrom('git_account_uses').selectAll().where('owner_id', '=', ownerId).orderBy('created_at', 'desc').limit(Math.min(limit, 200)).execute()
    );

    return rows.map((row) => ({
      accountId: row.account_id,
      chatId: row.chat_id,
      host: row.host,
      method: row.method,
      path: row.path,
      outcome: row.outcome,
      status: row.status,
      at: Number(row.created_at)
    }));
  }

  private rows(ownerId: string) {
    return runUnscoped(() => this.db.selectFrom('git_accounts').selectAll().where('owner_id', '=', ownerId).orderBy('created_at').execute());
  }
}

function viewOf(row: AccountRow, { server }: ResolvedServer): GitAccountInfo {
  return {
    id: row.id,
    serverId: server.id,
    providerId: server.providerId,
    host: server.host,
    label: row.label,
    method: row.method as GitAuthMethod,
    username: row.username,
    identity: row.identity,
    scopes: row.scopes,
    pathPrefix: row.path_prefix,
    isAutoApproved: !!row.auto_approve,
    needsSignIn: !!row.needs_sign_in,
    createdAt: Number(row.created_at)
  };
}
