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
  /**
   * What a person lets their chats use to reach private git hosts. The secret is encrypted and leaves the server only inside a request
   * to its own host: commands never see it. One record is one host, and optionally the part of its paths it is for (`acme/`).
   */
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
  /** Each request that went to a git host with a credential, or was stopped before: who, which credential, which chat, where, how it ended. Never the secret or a query string. */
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
