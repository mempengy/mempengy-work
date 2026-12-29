import { randomUUID } from 'node:crypto';
import type { GitUse } from './git-egress/egress';
import type { AppDb } from './domains';
import { runUnscoped } from './ownership';
import type { Cipher } from './settings/secrets';

export type GitCredentialKind = 'github' | 'gitlab' | 'password';

/** What a person sees of a credential: never the secret. */
export interface GitCredential {
  id: string;
  label: string;
  kind: GitCredentialKind;
  host: string;
  /** The part of the host's paths this is for, such as `acme/`. Empty for all of them. */
  pathPrefix: string;
  /** For `password` only. */
  username: string;
  isAutoApproved: boolean;
  needsSignIn: boolean;
  createdAt: number;
}

export interface GitCredentialInput {
  label: string;
  kind: GitCredentialKind;
  host: string;
  pathPrefix?: string;
  username?: string;
  secret: string;
}

/** What goes into one request to the credential's host. */
export interface GitSecret {
  username: string;
  secret: string;
}

const FIXED_USERNAMES: Record<Exclude<GitCredentialKind, 'password'>, string> = { github: 'x-access-token', gitlab: 'oauth2' };
const MAX_SECRET_LENGTH = 4096;

/** `https://GitHub.com/` and `github.com:443` are both `github.com`. */
export function normalizeGitHost(text: string): string {
  const withoutScheme = text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '');
  const host = withoutScheme.split('/')[0].replace(/:\d+$/, '');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || host.length > 190) {
    throw new Error('Write the host as a name such as github.com or gitlab.example.com.');
  }

  return host;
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

/** Whether a request path (`/acme/app.git/info/refs`) falls under a prefix from `normalizePathPrefix`. */
export function isUnderPrefix(requestPath: string, prefix: string): boolean {
  if (!prefix) {
    return true;
  }

  const path = requestPath.replace(/^\/+/, '').toLowerCase();

  return prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}.git`);
}

/** The credential for a host and path among those given: the longest matching path prefix, skipping one that needs a new secret. */
export function bestMatch<Credential extends Pick<GitCredential, 'host' | 'pathPrefix' | 'needsSignIn'>>(
  all: readonly Credential[],
  host: string,
  requestPath: string
): Credential | null {
  const wanted = host.toLowerCase();
  const matching = all.filter((credential) => credential.host === wanted && !credential.needsSignIn && isUnderPrefix(requestPath, credential.pathPrefix));

  return matching.sort((first, second) => second.pathPrefix.length - first.pathPrefix.length)[0] ?? null;
}

interface Row {
  id: string;
  label: string;
  kind: string;
  host: string;
  path_prefix: string;
  username: string;
  secret: string;
  auto_approve: number;
  needs_sign_in: number;
  created_at: number;
}

const viewOf = (row: Row): GitCredential => ({
  id: row.id,
  label: row.label,
  kind: row.kind as GitCredentialKind,
  host: row.host,
  pathPrefix: row.path_prefix,
  username: row.username,
  isAutoApproved: !!row.auto_approve,
  needsSignIn: !!row.needs_sign_in,
  createdAt: Number(row.created_at)
});

/**
 * The git credentials people set up on this server. Each belongs to one owner and is encrypted at rest. Only `use` returns a secret, and
 * only the egress that adds it to a request to its own host calls that: nothing here is sent to a computer.
 */
export class GitCredentials {
  constructor(
    private readonly db: AppDb,
    private readonly cipher: Cipher
  ) {}

  /** Whether secrets can be kept safely here. Without it nothing is stored. */
  canStore(): boolean {
    return this.cipher.available();
  }

  async list(ownerId: string): Promise<GitCredential[]> {
    const rows = await runUnscoped(() => this.db.selectFrom('repo_credentials').selectAll().where('owner_id', '=', ownerId).orderBy('created_at').execute());

    return rows.map((row) => viewOf(row as Row));
  }

  async add(ownerId: string, input: GitCredentialInput): Promise<GitCredential> {
    if (!this.canStore()) {
      throw new Error('This server has no encryption key set, so it cannot keep a credential safely. Set PENGY_SECRET_KEY.');
    }

    const label = input.label.trim();
    const secret = input.secret.trim();
    if (!label || label.length > 80) {
      throw new Error('Give the credential a name of up to 80 characters.');
    }

    if (!['github', 'gitlab', 'password'].includes(input.kind)) {
      throw new Error('Choose GitHub, GitLab, or a user name and password.');
    }

    if (!secret || secret.length > MAX_SECRET_LENGTH || /[\r\n]/.test(secret)) {
      throw new Error('Paste the token or password on one line.');
    }

    const username = input.kind === 'password' ? (input.username ?? '').trim() : '';
    if (input.kind === 'password' && (!username || /[\r\n:]/.test(username))) {
      throw new Error('A user name and password credential needs a user name.');
    }

    const row: Row = {
      id: randomUUID(),
      label,
      kind: input.kind,
      host: normalizeGitHost(input.host),
      path_prefix: normalizePathPrefix(input.pathPrefix),
      username,
      secret: this.cipher.encrypt(secret),
      auto_approve: 0,
      needs_sign_in: 0,
      created_at: Date.now()
    };
    await runUnscoped(() =>
      this.db
        .insertInto('repo_credentials')
        .values({ ...row, owner_id: ownerId })
        .execute()
    );

    return viewOf(row);
  }

  async remove(ownerId: string, id: string): Promise<boolean> {
    const result = await runUnscoped(() => this.db.deleteFrom('repo_credentials').where('id', '=', id).where('owner_id', '=', ownerId).executeTakeFirst());

    return Number(result.numDeletedRows) > 0;
  }

  async setAutoApproved(ownerId: string, id: string, isAutoApproved: boolean): Promise<boolean> {
    const result = await runUnscoped(() =>
      this.db
        .updateTable('repo_credentials')
        .set({ auto_approve: isAutoApproved ? 1 : 0 })
        .where('id', '=', id)
        .where('owner_id', '=', ownerId)
        .executeTakeFirst()
    );

    return Number(result.numUpdatedRows) > 0;
  }

  /** The host refused the secret: say so, so the person is asked for a new one instead of the old one being sent again. */
  async markNeedsSignIn(ownerId: string, id: string): Promise<void> {
    await runUnscoped(() => this.db.updateTable('repo_credentials').set({ needs_sign_in: 1 }).where('id', '=', id).where('owner_id', '=', ownerId).execute());
  }

  /** Whether anyone has a credential that works: whether commands on this machine need the proxy at all. */
  async hasAny(): Promise<boolean> {
    const row = await runUnscoped(() => this.db.selectFrom('repo_credentials').select('id').where('needs_sign_in', '=', 0).limit(1).executeTakeFirst());

    return !!row;
  }

  /** The credential for a request to a host and path: the one with the longest matching prefix, not one that needs a new secret. */
  async find(ownerId: string, host: string, requestPath: string): Promise<GitCredential | null> {
    return bestMatch(await this.list(ownerId), host, requestPath);
  }

  /** Whether the person has any credential for this host, whatever the path: tells which hosts a computer routes through the server. */
  async hostsOf(ownerId: string): Promise<string[]> {
    const all = await this.list(ownerId);

    return [...new Set(all.filter((credential) => !credential.needsSignIn).map((credential) => credential.host))];
  }

  /** The user name and secret to put in a request to this credential's host. */
  async use(ownerId: string, id: string): Promise<GitSecret | null> {
    const row = await runUnscoped(() =>
      this.db.selectFrom('repo_credentials').selectAll().where('id', '=', id).where('owner_id', '=', ownerId).executeTakeFirst()
    );
    if (!row) {
      return null;
    }

    const kind = row.kind as GitCredentialKind;

    return { username: kind === 'password' ? row.username : FIXED_USERNAMES[kind], secret: this.cipher.decrypt(row.secret) };
  }

  /** Keeps a record of one use. A failure to write it never stops the request: the record is for the person, not for the host. */
  async recordUse(use: GitUse): Promise<void> {
    try {
      await runUnscoped(() =>
        this.db
          .insertInto('repo_credential_uses')
          .values({
            id: randomUUID(),
            owner_id: use.ownerId,
            credential_id: use.credentialId ?? '',
            chat_id: use.chatId,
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
            .deleteFrom('repo_credential_uses')
            .where('created_at', '<', Date.now() - USE_RETENTION_MS)
            .execute()
        );
      }
    } catch {
      // not recorded
    }
  }

  /** What this owner's credentials were last used for, newest first. */
  async recentUses(ownerId: string, limit = 50): Promise<GitUseView[]> {
    const rows = await runUnscoped(() =>
      this.db.selectFrom('repo_credential_uses').selectAll().where('owner_id', '=', ownerId).orderBy('created_at', 'desc').limit(Math.min(limit, 200)).execute()
    );

    return rows.map((row) => ({
      credentialId: row.credential_id,
      chatId: row.chat_id,
      host: row.host,
      method: row.method,
      path: row.path,
      outcome: row.outcome,
      status: row.status,
      at: Number(row.created_at)
    }));
  }
}

const USE_RETENTION_MS = 30 * 86_400_000;

/** One line of what a credential was used for. */
export interface GitUseView {
  credentialId: string;
  chatId: string;
  host: string;
  method: string;
  path: string;
  outcome: string;
  status: number | null;
  at: number;
}
