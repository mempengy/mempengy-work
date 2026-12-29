// The visuals' data as it is kept: the bytes in the blob store, and which of them belong together in the feature's own database.
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { CONTENT_TYPES, type FeatureDataSide } from '@mempengy/feature-api/main';
import type { ShownData, ShownFile } from './operations';

const ID = /^[0-9a-f-]{36}$/;

export interface VisualsDatabase {
  visuals_shown: {
    id: string;
    thread_id: string;
    files_json: string;
    created_at: number;
  };
}

/** The blob keys by file name. A row that cannot be read names none. */
function parseFiles(raw: string): Record<string, string> {
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

export function createVisualsData({ db, blobs, ownerId }: FeatureDataSide<VisualsDatabase>): ShownData {
  const forget = (keys: string[]) => Promise.all(keys.map((key) => blobs.delete(key).catch(() => undefined)));

  return {
    shown: {
      async add(threadId: string, files: ShownFile[]) {
        const id = randomUUID();
        const fileMap: Record<string, string> = {};
        try {
          for (const { name, bytes } of files) {
            fileMap[name] = await blobs.put(bytes, {
              ownerId,
              contentType: CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream',
              filename: name
            });
          }

          await db.kysely
            .insertInto('visuals_shown')
            .values({ id, thread_id: threadId, files_json: JSON.stringify(fileMap), created_at: Date.now() })
            .execute();
        } catch (error) {
          await forget(Object.values(fileMap));
          throw error;
        }

        return id;
      },

      async file(id, name) {
        if (!ID.test(id)) {
          return null;
        }

        const row = await db.kysely.selectFrom('visuals_shown').select('files_json').where('id', '=', id).executeTakeFirst();
        const files = row ? parseFiles(row.files_json) : {};
        const key = Object.hasOwn(files, name) ? files[name] : undefined;

        return key ? ((await blobs.get(key)) ?? null) : null;
      },

      async list() {
        const rows = await db.kysely.selectFrom('visuals_shown').select(['id', 'thread_id']).execute();

        return rows.map((row) => ({ id: row.id, threadId: row.thread_id }));
      },

      async remove(ids) {
        for (const id of ids) {
          const row = await db.kysely.selectFrom('visuals_shown').select('files_json').where('id', '=', id).executeTakeFirst();
          if (row) {
            await forget(Object.values(parseFiles(row.files_json)));
            await db.kysely.deleteFrom('visuals_shown').where('id', '=', id).execute();
          }
        }
      }
    }
  };
}
