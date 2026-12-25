import { api, flushEditors, save } from '../../../src/feature-api/renderer';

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
