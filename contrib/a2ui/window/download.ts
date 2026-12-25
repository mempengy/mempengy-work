import { api, flushEditors, save } from '../../../src/feature-api/renderer';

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
