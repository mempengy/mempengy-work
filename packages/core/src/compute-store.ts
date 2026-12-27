import type { Selectable } from 'kysely';
import type { AppDb, ComputeRuntimesTable } from './domains';
import { runUnscoped } from './ownership';
import type { RuntimeStore, StoredRuntime } from './workspace/remote';

const runtimeOf = (row: Selectable<ComputeRuntimesTable>): StoredRuntime => ({
  runtimeId: row.id,
  ownerId: row.owner_id,
  workspaceId: row.workspace_id,
  label: row.label,
  secretHash: row.secret_hash,
  createdAt: Number(row.created_at),
  lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at)
});

/**
 * The runtime records, in the app database. A runtime opens its channel before any user is signed in, so the door and the routing copy
 * read across owners; everything a user does with their own runtimes goes through the registry, which checks the owner.
 */
export function createDatabaseRuntimeStore(db: AppDb): RuntimeStore {
  return {
    insert: async (runtime) => {
      await runUnscoped(() =>
        db
          .insertInto('compute_runtimes')
          .values({
            id: runtime.runtimeId,
            owner_id: runtime.ownerId,
            workspace_id: runtime.workspaceId,
            label: runtime.label,
            secret_hash: runtime.secretHash,
            created_at: runtime.createdAt,
            last_seen_at: runtime.lastSeenAt
          })
          .execute()
      );
    },
    find: async (runtimeId) => {
      const row = await runUnscoped(() => db.selectFrom('compute_runtimes').selectAll().where('id', '=', runtimeId).executeTakeFirst());

      return row ? runtimeOf(row) : null;
    },
    remove: async (runtimeId, ownerId) => {
      const result = await runUnscoped(() => db.deleteFrom('compute_runtimes').where('id', '=', runtimeId).where('owner_id', '=', ownerId).executeTakeFirst());

      return Number(result.numDeletedRows) > 0;
    },
    all: async () => {
      const rows = await runUnscoped(() => db.selectFrom('compute_runtimes').selectAll().execute());

      return rows.map(runtimeOf);
    },
    touch: async (runtimeId, at) => {
      await runUnscoped(() => db.updateTable('compute_runtimes').set({ last_seen_at: at }).where('id', '=', runtimeId).execute());
    }
  };
}
