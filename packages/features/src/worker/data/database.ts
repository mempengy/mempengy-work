// What the worker feature keeps, as it is in the feature's own database.
import type { FeatureDataSide } from '@mempengy/feature-api/main';
import type { WorkerStatus } from '@mempengy/shared/features/worker/common/types';
import type { WorkerData } from './operations';

export interface WorkerDatabase {
  workers: {
    thread_id: string;
    parent_thread_id: string;
    name: string;
    branch: string;
    path: string;
    base_commit: string;
    status: WorkerStatus;
    summary: string;
    notified: number;
    created_at: number;
  };
}

export function createWorkerData({ db }: FeatureDataSide<WorkerDatabase>): WorkerData {
  const table = () => db.kysely;

  return {
    workers: {
      async list() {
        const rows = await table().selectFrom('workers').selectAll().execute();

        return rows.map((row) => ({
          threadId: String(row.thread_id),
          parentThreadId: String(row.parent_thread_id),
          name: String(row.name),
          branch: String(row.branch),
          path: String(row.path),
          baseCommit: String(row.base_commit),
          status: String(row.status) as WorkerStatus,
          summary: String(row.summary),
          createdAt: Number(row.created_at),
          notified: Number(row.notified) ? 1 : 0
        }));
      },

      async register({ threadId, parentThreadId, name, branch, path, baseCommit, status, summary, notified, createdAt }) {
        await table()
          .insertInto('workers')
          .values({
            thread_id: threadId,
            parent_thread_id: parentThreadId,
            name,
            branch,
            path,
            base_commit: baseCommit,
            status,
            summary,
            notified,
            created_at: createdAt
          })
          .execute();
      },

      async change(threadId, change) {
        await table().updateTable('workers').set(change).where('thread_id', '=', threadId).execute();
      },

      async interrupt(threadIds) {
        if (threadIds.length) {
          await table().updateTable('workers').set({ status: 'interrupted' }).where('thread_id', 'in', threadIds).where('status', '=', 'running').execute();
        }
      },

      async markTold(threadIds) {
        if (threadIds.length) {
          await table().updateTable('workers').set({ notified: 1 }).where('thread_id', 'in', threadIds).execute();
        }
      },

      async forget(threadId) {
        await table()
          .deleteFrom('workers')
          .where((eb) => eb.or([eb('thread_id', '=', threadId), eb('parent_thread_id', '=', threadId)]))
          .execute();
      }
    }
  };
}
