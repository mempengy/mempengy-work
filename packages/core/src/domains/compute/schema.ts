import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  /** The compute runtimes a user has joined to the server. The secret is kept only as a hash; the credential is shown once, when issued. */
  compute_runtimes: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      /** The workspace this runtime serves, or empty for all of the owner's workspaces. */
      workspace_id: col.string(191, { notNull: true, default: '' }),
      label: col.string(191, { notNull: true }),
      secret_hash: col.string(64, { notNull: true }),
      created_at: col.bigint({ notNull: true }),
      last_seen_at: col.bigint(),
      /** The server process this computer is connected to right now, or empty when it is not connected. */
      node_id: col.string(191, { notNull: true, default: '' }),
      /** The folder on the computer where its projects live, as the computer reported it when it connected. */
      workspace_root: col.string(500, { notNull: true, default: '' })
    },
    indexes: [{ name: 'compute_runtimes_owner', columns: ['owner_id'] }]
  },
  /**
   * What a person gives a computer to join: single-use and short-lived. Redeeming one makes the runtime and its long-lived credential,
   * so the long-lived secret never has to be typed into a command line. Only a hash of the secret is kept.
   */
  compute_join_tokens: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      workspace_id: col.string(191, { notNull: true, default: '' }),
      label: col.string(191, { notNull: true }),
      secret_hash: col.string(64, { notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'compute_join_tokens_owner', columns: ['owner_id'] }]
  },
  /** Left from before git providers: nothing reads it. `git_accounts` holds what it did. Kept so no migration drops a person's data. */
  repo_credentials: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      label: col.string(191, { notNull: true }),
      /** `github`, `gitlab` or `password`: which user name git is given with the secret. */
      kind: col.string(32, { notNull: true }),
      host: col.string(191, { notNull: true }),
      /** The paths on the host this is for, such as `acme/`. Empty for all of them. */
      path_prefix: col.string(191, { notNull: true, default: '' }),
      /** For `password` only; the other kinds have a fixed user name. */
      username: col.string(191, { notNull: true, default: '' }),
      secret: col.text({ notNull: true }),
      /** `oauth`, `pat` or `password`: how this credential was obtained. */
      auth_method: col.string(32, { notNull: true, default: 'pat' }),
      /** Base HTTPS origin when self-hosted (e.g. `https://gitlab.corp.com`). Empty uses `https://<host>`. */
      base_url: col.string(500, { notNull: true, default: '' }),
      /** Verified account handle (e.g. `@mhilmy`), when known. */
      account: col.string(191, { notNull: true, default: '' }),
      /** Encrypted OAuth refresh token, or empty when none. */
      refresh_token: col.text({ notNull: true, default: '' }),
      /** Epoch milliseconds when an OAuth access token expires, if expiring. */
      expires_at: col.bigint(),
      /** Space-separated OAuth or PAT scopes, when reported by the host. */
      scopes: col.string(500, { notNull: true, default: '' }),
      /** OAuth client ID used to obtain and refresh this token (including Dynamic Client Registration). */
      client_id: col.string(191, { notNull: true, default: '' }),
      /** The person chose not to be asked before each chat uses it. */
      auto_approve: col.boolean({ notNull: true, default: 0 }),
      /** The host refused it: it needs a new secret before it is used again. */
      needs_sign_in: col.boolean({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'repo_credentials_owner', columns: ['owner_id'] }]
  },
  /** Left from before git providers: nothing reads it. `git_account_uses` holds what it did. */
  repo_credential_uses: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      credential_id: col.string(191, { notNull: true, default: '' }),
      chat_id: col.string(191, { notNull: true }),
      host: col.string(191, { notNull: true }),
      method: col.string(16, { notNull: true }),
      path: col.string(512, { notNull: true }),
      outcome: col.string(32, { notNull: true }),
      status: col.integer(),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'repo_credential_uses_owner', columns: ['owner_id', 'created_at'] }]
  },
  /** The self-hosted git servers a person added: a provider at an address. Public servers and the administrator's are not stored. */
  git_servers: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      /** The feature's git provider, such as `gitlab`. */
      provider_id: col.string(64, { notNull: true }),
      /** Origin plus any path the server lives under, no slash at the end. */
      base_url: col.string(500, { notNull: true }),
      host: col.string(191, { notNull: true }),
      label: col.string(191, { notNull: true }),
      /** The OAuth client id of an app registered on the server for this app, or empty. */
      client_id: col.string(191, { notNull: true, default: '' }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'git_servers_owner', columns: ['owner_id'] }]
  },
  /**
   * What a person signed in to a git server with, for their chats and features to use. The secret is encrypted and leaves the server only
   * inside a request to that server: commands and features never see it. Optionally only for part of the server's paths (`acme/`).
   */
  git_accounts: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      server_id: col.string(191, { notNull: true }),
      label: col.string(191, { notNull: true }),
      /** `oauth`, `token` or `password`. */
      method: col.string(32, { notNull: true }),
      /** For `password` only; git sends the provider's user name with a token. */
      username: col.string(191, { notNull: true, default: '' }),
      secret: col.text({ notNull: true }),
      /** Encrypted OAuth refresh token, or empty. */
      refresh_token: col.text({ notNull: true, default: '' }),
      /** Epoch milliseconds when an OAuth access token expires, if it does. */
      expires_at: col.bigint(),
      /** The OAuth client that issued the token, to renew it with. */
      client_id: col.string(191, { notNull: true, default: '' }),
      /** Who the host says the token belongs to, such as `@mhilmy`. */
      identity: col.string(191, { notNull: true, default: '' }),
      scopes: col.string(500, { notNull: true, default: '' }),
      /** The paths on the server this is for, such as `acme/`. Empty for all of them. */
      path_prefix: col.string(191, { notNull: true, default: '' }),
      /** The person chose not to be asked before each chat uses it. */
      auto_approve: col.boolean({ notNull: true, default: 0 }),
      /** The host refused it: it needs a new sign-in before it is used again. */
      needs_sign_in: col.boolean({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'git_accounts_owner', columns: ['owner_id'] }]
  },
  /** Each request that went to a git server with an account, or was stopped before: who, which account, which chat, where, how it ended. Never the secret or a query string. */
  git_account_uses: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      account_id: col.string(191, { notNull: true, default: '' }),
      /** Empty when no chat asked: a feature fetching for the person. */
      chat_id: col.string(191, { notNull: true, default: '' }),
      host: col.string(191, { notNull: true }),
      method: col.string(16, { notNull: true }),
      path: col.string(512, { notNull: true }),
      outcome: col.string(32, { notNull: true }),
      status: col.integer(),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'git_account_uses_owner', columns: ['owner_id', 'created_at'] }]
  },
  /**
   * Who a person is to the sign-in, as far as starting their computer needs it: groups and the named values the administrator maps
   * from the sign-in (such as `uid`). It is rewritten whenever the person's session says something different, so a computer is
   * started with what the sign-in last vouched for, on whichever server starts it.
   */
  compute_identities: {
    columns: {
      owner_id: col.string(191, { primaryKey: true }),
      groups: col.text({ notNull: true }),
      attributes: col.text({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    }
  }
});
