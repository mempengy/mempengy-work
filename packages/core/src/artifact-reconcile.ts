import type { AppDb } from './domains';
import type { Artifact } from '@mempengy/shared/ipc';

/**
 * A write that says which version it was based on must not silently overwrite a newer one. A document is not written this way. Anything else is refused, so the agent reads the text again.
 */
export async function reconcileWrite(db: AppDb, cur: Artifact, base: number, incoming: string): Promise<string> {
  if (base > cur.version) {
    throw new Error(`Version ${base} of #${cur.id} does not exist; it is at version ${cur.version}. Call artifact_read.`);
  }

  const row = await db.selectFrom('artifacts').select('user_edited').where('id', '=', cur.id).executeTakeFirst();
  const userEdited = row?.user_edited === 1;
  if (base === cur.version && !userEdited) {
    return incoming;
  }

  const baseRow = await db
    .selectFrom('artifact_versions')
    .select('markdown')
    .where('doc_id', '=', cur.id)
    .where('version', '=', base)
    .orderBy('id', 'asc')
    .limit(1)
    .executeTakeFirst();
  if (base === cur.version && !baseRow) {
    return incoming;
  }

  throw new Error(
    `#${cur.id} changed since you read it (you read version ${base}, it is now version ${cur.version}). Call artifact_read and make your change again on the current text.`
  );
}
