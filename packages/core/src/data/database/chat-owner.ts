import type { AppDb } from '../../domains';
import { OWNED_KINDS } from '../../chat-owner';

/** The chat whose documents, folder and project this one works in: for a side chat or an agent a feature runs, its parent chat; for any other, itself. */
export async function ownerChatOf(db: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<string> {
  const parentOf = async (id: string) => {
    const row = await db.selectFrom('threads').select(['kind', 'parent_thread_id']).where('id', '=', id).executeTakeFirst();
    if (!row?.kind || !OWNED_KINDS.includes(row.kind) || !row.parent_thread_id) {
      return undefined;
    }

    const parent = await db.selectFrom('threads').select('id').where('id', '=', row.parent_thread_id).executeTakeFirst();

    return parent?.id;
  };

  const seen = new Set<string>();
  let current = threadId;
  while (!seen.has(current)) {
    seen.add(current);
    current = (await parentOf(current)) ?? current;
  }

  return current;
}
