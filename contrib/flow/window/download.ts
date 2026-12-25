import { api } from '../../../src/renderer/src/api';
import { save } from '../../../src/renderer/src/components/downloads';
import { flushEditors } from '../../../src/renderer/src/components/editor-state';

/** Download the active flow artifact as a .json file. */
export async function downloadFlow(threadId: string | null, docId: number) {
  if (!threadId) {
    return;
  }

  await flushEditors();
  const artifact = await api.artifacts.get(threadId, docId);
  if (!artifact) {
    return;
  }

  save(new Blob([artifact.markdown], { type: 'application/json' }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'flow'}.json`);
}
