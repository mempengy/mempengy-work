import { api } from '../api';
import { decodePlaceId } from '../../../shared/place-id';
import { guarded } from '../state/notice';

/** Triggers a browser download of a workspace file via `GET /api/files/download`. */
export function downloadWorkspaceFile(path: string, threadId?: string | null): void {
  if (threadId && decodePlaceId(threadId)) {
    void guarded(api.files.read(path, threadId)).then((file) => {
      if (file) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([file.bytes as BlobPart]));
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    });

    return;
  }

  const params = new URLSearchParams({ path });
  if (threadId) {
    params.set('threadId', threadId);
  }

  const link = document.createElement('a');
  link.href = `/api/files/download?${params.toString()}`;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
