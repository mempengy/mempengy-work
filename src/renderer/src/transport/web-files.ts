/** Triggers a browser download of a workspace file via `GET /api/files/download`. */
export function downloadWorkspaceFile(path: string, threadId?: string | null): void {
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
