// Shared database store for pending Hub git OAuth PKCE callbacks (`oauth_pending_states`, `kind: 'git'`),
// so any control-plane replica can complete a sign-in callback even if a different replica started it.
import type { AppDb } from '../domains';
import { runUnscoped } from '../ownership';
import type { Cipher } from '../settings/secrets';
import type { GitOAuthPendingStore, GitPendingPkceRecord } from './authenticator';

export function createGitOAuthPendingStore(db: AppDb, cipher: Cipher): GitOAuthPendingStore {
  return {
    async save(state: string, record: GitPendingPkceRecord, expiresAt: number): Promise<void> {
      const encrypted = cipher.encrypt(JSON.stringify(record));
      await runUnscoped(() =>
        db
          .insertInto('oauth_pending_states')
          .values({
            state,
            owner_id: record.ownerId,
            kind: 'git',
            mode: 'redirect',
            target_id: record.serverId,
            payload_encrypted: encrypted,
            interval_ms: 0,
            next_poll_at: 0,
            expires_at: expiresAt
          })
          .execute()
      );
    },

    async take(state: string): Promise<GitPendingPkceRecord | null> {
      const row = await runUnscoped(() =>
        db.selectFrom('oauth_pending_states').selectAll().where('state', '=', state).where('kind', '=', 'git').executeTakeFirst()
      );
      if (!row) {
        return null;
      }

      await runUnscoped(() => db.deleteFrom('oauth_pending_states').where('state', '=', state).where('kind', '=', 'git').execute());
      if (Number(row.expires_at) < Date.now()) {
        return null;
      }

      return JSON.parse(cipher.decrypt(row.payload_encrypted)) as GitPendingPkceRecord;
    },

    async remove(state: string): Promise<void> {
      await runUnscoped(() => db.deleteFrom('oauth_pending_states').where('state', '=', state).where('kind', '=', 'git').execute());
    }
  };
}
