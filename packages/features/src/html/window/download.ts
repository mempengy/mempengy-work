import { api, flushEditors, save } from '@mempengy/feature-api/renderer';
import { buildMockupSrcDoc } from '@mempengy/shared/features/html/common/html';

/** Download the active canvas as a standalone .html file. */
export async function downloadHtml(threadId: string | null, docId: number) {
  if (!threadId) {
    return;
  }

  await flushEditors();
  const artifact = await api.artifacts.get(threadId, docId);
  if (!artifact) {
    return;
  }

  save(new Blob([buildMockupSrcDoc(artifact.markdown)], { type: 'text/html' }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'canvas'}.html`);
}
