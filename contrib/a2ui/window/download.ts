import { api } from '../../../src/renderer/src/api';
import { save } from '../../../src/renderer/src/components/downloads';
import { flushEditors } from '../../../src/renderer/src/components/editor-state';

/** Download the active visual as a .json file. */
export async function downloadA2ui(threadId: string | null, docId: number) {
  if (!threadId) {
    return;
  }

  await flushEditors();
  const artifact = await api.artifacts.get(threadId, docId);
  if (!artifact) {
    return;
  }

  save(new Blob([artifact.markdown], { type: 'application/json' }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'visual'}.json`);
}
