import { eq } from 'drizzle-orm';
import type { orm } from './migrations';
import { threads, type ThreadKind } from './schema';

/** The kinds of chat that work in another chat's documents, folder and project: it is their parent. */
export const OWNED_KINDS: readonly ThreadKind[] = ['side', 'agent'];

/** The chat whose documents, folder and project this one works in: for a side chat or an agent a feature runs, its parent chat; for any other, itself. */
export function ownerChatOf(db: ReturnType<typeof orm>, threadId: string): string {
  const parentOf = (id: string) => {
    const row = db.select({ kind: threads.kind, parent: threads.parentThreadId }).from(threads).where(eq(threads.id, id)).get();

    if (!row?.kind || !OWNED_KINDS.includes(row.kind) || !row.parent) {
      return undefined;
    }

    // A parent that is gone leaves the chat standing on its own.
    return db.select({ id: threads.id }).from(threads).where(eq(threads.id, row.parent)).get()?.id;
  };

  const seen = new Set<string>();
  let current = threadId;
  while (!seen.has(current)) {
    seen.add(current);
    current = parentOf(current) ?? current;
  }

  return current;
}
