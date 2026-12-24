import { and, asc, eq } from 'drizzle-orm';
import type { orm as ormOf } from './migrations';
import { artifactVersions, artifacts } from './schema';
import type { Artifact } from '../shared/ipc';
import { mergeStaleWrite } from './artifact-rows';

type Orm = ReturnType<typeof ormOf>;

/**
 * A write that says which version it was based on must not silently overwrite a newer one. A document merges the change with what is
 * stored now (the user's edits included), as far as the blocks allow. Anything else is refused, so the agent reads the text again.
 */
export function reconcileWrite(orm: Orm, cur: Artifact, base: number, incoming: string): string {
  if (base > cur.version) {
    throw new Error(`Version ${base} of #${cur.id} does not exist; it is at version ${cur.version}. Call artifact_read.`);
  }

  const userEdited = orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 1;
  if (base === cur.version && !userEdited) {
    return incoming;
  }

  const baseRow = orm
    .select({ markdown: artifactVersions.markdown })
    .from(artifactVersions)
    .where(and(eq(artifactVersions.docId, cur.id), eq(artifactVersions.version, base)))
    .orderBy(asc(artifactVersions.id))
    .limit(1)
    .get();
  if (base === cur.version && !baseRow) {
    return incoming;
  }

  if (cur.kind === 'doc' && baseRow) {
    return mergeStaleWrite({ id: cur.id, base, current: cur.version }, baseRow.markdown, incoming, cur.markdown);
  }

  throw new Error(
    `#${cur.id} changed since you read it (you read version ${base}, it is now version ${cur.version}). Call artifact_read and make your change again on the current text.`
  );
}
