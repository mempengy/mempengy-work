import { eq } from 'drizzle-orm';
import type { orm } from './migrations';
import { huddleMembers, huddles, sideChats, threads } from './schema';

/** The chat whose documents, folder and project this one works in: for a side chat or a huddle member the chat it belongs to, for any other itself. */
export function ownerChatOf(db: ReturnType<typeof orm>, threadId: string): string {
  const parentOf = (id: string) =>
    db
      .select({ id: huddles.threadId })
      .from(huddleMembers)
      .innerJoin(huddles, eq(huddles.id, huddleMembers.huddleId))
      .where(eq(huddleMembers.threadId, id))
      .get()?.id ??
    db.select({ id: threads.parentThreadId }).from(sideChats).innerJoin(threads, eq(threads.id, sideChats.threadId)).where(eq(sideChats.threadId, id)).get()
      ?.id;
  const seen = new Set<string>();
  let current = threadId;
  while (!seen.has(current)) {
    seen.add(current);
    current = parentOf(current) ?? current;
  }

  return current;
}
