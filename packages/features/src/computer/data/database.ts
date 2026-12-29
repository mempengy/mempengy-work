// What the computer feature keeps, as it is in the feature's own database.
import type { FeatureDataSide } from '@mempengy/feature-api/main';
import type { ComputerData } from './operations';

export interface ComputerDatabase {
  chat_access: {
    thread_id: string;
    is_allowed: number;
    apps: string;
  };
}

function parseApps(raw: string | undefined): string[] {
  try {
    const apps: unknown = JSON.parse(raw ?? '[]');

    return Array.isArray(apps) ? apps.filter((app): app is string => typeof app === 'string') : [];
  } catch {
    return [];
  }
}

export function createComputerData({ db }: FeatureDataSide<ComputerDatabase>): ComputerData {
  return {
    access: {
      async list() {
        const rows = await db.kysely.selectFrom('chat_access').selectAll().execute();

        return rows.map((row) => ({ threadId: row.thread_id, isAllowed: !!row.is_allowed, apps: parseApps(row.apps) }));
      },

      async allow(threadId) {
        await db.kysely
          .insertInto('chat_access')
          .values({ thread_id: threadId, is_allowed: 1, apps: '[]' })
          .onConflict((oc) => oc.column('thread_id').doUpdateSet({ is_allowed: 1 }))
          .execute();
      },

      async allowApps(threadId, apps) {
        await db.transaction(async (tx) => {
          const row = await tx.selectFrom('chat_access').select('apps').where('thread_id', '=', threadId).executeTakeFirst();
          const merged = JSON.stringify([...new Set([...parseApps(row?.apps), ...apps])]);
          await tx
            .insertInto('chat_access')
            .values({ thread_id: threadId, is_allowed: 0, apps: merged })
            .onConflict((oc) => oc.column('thread_id').doUpdateSet({ apps: merged }))
            .execute();
        });
      },

      async forget(threadIds) {
        for (const threadId of threadIds) {
          await db.kysely.deleteFrom('chat_access').where('thread_id', '=', threadId).execute();
        }
      }
    }
  };
}
