import { api } from '@/api';
import { docList, markSeen } from '@/docs';
import { errorMessage } from '../../../../shared/errors';

/** Renames an artifact and updates the list the tabs and menus read. Returns why it was refused, or null. */
export async function renameArtifact(threadId: string, docId: number, title: string): Promise<string | null> {
  const old = docList.value.find((d) => d.id === docId);
  if (!old || title.trim() === old.title) {
    return null;
  }

  try {
    const next = await api.artifacts.rename(threadId, docId, title);
    markSeen(docList.value.map((d) => (d.id === docId ? { ...d, title: next.title } : d)));

    return null;
  } catch (e) {
    return errorMessage(e);
  }
}
