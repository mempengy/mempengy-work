import { activeId } from '@/state';
import { api } from '@/api';
import { currentDoc } from './doc-comments';
import { flushEditors } from './editor-state';

const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url;
  el.download = name;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** The document being shown as a .md download. */
export async function downloadArtifact() {
  const id = activeId.value;
  if (!id) {
    return;
  }

  await flushEditors();
  const a = await api.artifacts.get(id, currentDoc.value ?? undefined);
  if (!a) {
    return;
  }

  save(new Blob([a.markdown], { type: 'text/markdown' }), `${a.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.md`);
}

/** Download the active flow artifact as a .json file. */
export async function downloadFlow(docId: number) {
  const id = activeId.value;
  if (!id) {
    return;
  }

  await flushEditors();
  const a = await api.artifacts.get(id, docId);
  if (!a) {
    return;
  }

  save(new Blob([a.markdown], { type: 'application/json' }), `${a.title.replace(/[^\w .-]+/g, '').trim() || 'flow'}.json`);
}
