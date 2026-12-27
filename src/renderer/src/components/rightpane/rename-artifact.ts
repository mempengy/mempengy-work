import { api } from '@/api';
import { docsOf, markSeen } from '@/docs';
import { artifactTick, flushEditors } from '../editor-state';
import { errorMessage } from '../../../../shared/errors';

/** Renames an artifact and updates the list the tabs and menus read. Returns why it was refused, or null. */
export async function renameArtifact(threadId: string, docId: number, title: string): Promise<string | null> {
  const old = docsOf(threadId).find((doc) => doc.id === docId);
  if (!old || title.trim() === old.title) {
    return null;
  }

  try {
    await flushEditors(); // typing not yet saved goes in under the old name, not over the new one
    const next = await api.artifacts.rename(threadId, docId, title);
    markSeen(
      threadId,
      docsOf(threadId).map((doc) => (doc.id === docId ? { ...doc, title: next.title } : doc))
    );
    artifactTick.value++; // an open document shows its title from the stored text

    return null;
  } catch (e) {
    return errorMessage(e);
  }
}
