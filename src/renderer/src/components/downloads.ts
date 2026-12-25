import { api } from '@/api';

import { flushEditors } from './editor-state';

export const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url;
  el.download = name;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** The document being shown as a .md download. */
export async function downloadArtifact(id: string | null, docId: number) {
  if (!id) {
    return;
  }

  await flushEditors();
  const artifact = await api.artifacts.get(id, docId);
  if (!artifact) {
    return;
  }

  save(new Blob([artifact.markdown], { type: 'text/markdown' }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.md`);
}

/** The document being shown as a Word file, made by the main process from its text. */
export async function downloadWord(id: string | null, docId: number) {
  if (!id) {
    return;
  }

  await flushEditors();
  const [bytes, artifact] = await Promise.all([api.artifacts.exportDocx(id, docId), api.artifacts.get(id, docId)]);
  if (!bytes || !artifact) {
    return;
  }

  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  save(new Blob([bytes as BlobPart], { type }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.docx`);
}

/** The document being shown as a PDF, printed by the main process from its text. */
export async function downloadPdf(id: string | null, docId: number) {
  if (!id) {
    return;
  }

  await flushEditors();
  const [bytes, artifact] = await Promise.all([api.artifacts.exportPdf(id, docId), api.artifacts.get(id, docId)]);
  if (!bytes || !artifact) {
    return;
  }

  save(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.pdf`);
}

/** The spreadsheet being shown as the .xlsx file it is. */
export async function downloadSheet(id: string | null, docId: number) {
  if (!id) {
    return;
  }

  await flushEditors();
  const [bytes, artifact] = await Promise.all([api.artifacts.getBytes(id, docId), api.artifacts.get(id, docId)]);
  if (!bytes || !artifact) {
    return;
  }

  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  save(new Blob([bytes as BlobPart], { type }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'spreadsheet'}.xlsx`);
}

/** The presentation being shown as the .pptx file it is. */
export async function downloadDeck(id: string | null, docId: number) {
  if (!id) {
    return;
  }

  await flushEditors();
  const [bytes, artifact] = await Promise.all([api.artifacts.getBytes(id, docId), api.artifacts.get(id, docId)]);
  if (!bytes || !artifact) {
    return;
  }

  const type = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  save(new Blob([bytes as BlobPart], { type }), `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'presentation'}.pptx`);
}
