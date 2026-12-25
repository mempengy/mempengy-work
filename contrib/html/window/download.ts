import { api } from '../../../src/renderer/src/api';
import { save } from '../../../src/renderer/src/components/downloads';
import { flushEditors } from '../../../src/renderer/src/components/editor-state';
import { buildMockupSrcDoc } from '../../../src/shared/html';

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
