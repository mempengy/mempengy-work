// A download from a chat's folders, which only the container has (docs/container-contract.md, "Downloads and pages").
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Call } from '../../ipc/call';
import type { WorkspaceFiles } from '../../workspace-files';
import { FILE_PART_BYTES, type FilePart } from '../protocol';

/** Answers `files:part`: nothing when there is no such file in the chat's folders. */
export function filePartCall(files: Pick<WorkspaceFiles, 'locate'>): Call {
  return async (_senderId, path, threadId, offset): Promise<FilePart | null> => {
    const found = await files.locate(String(path), typeof threadId === 'string' ? threadId : undefined);
    const handle = found ? await open(found).catch(() => null) : null;
    if (!found || !handle) {
      return null;
    }

    try {
      const stats = await handle.stat();
      if (!stats.isFile()) {
        return null;
      }

      const { size, mtimeMs } = stats;

      const start = Math.min(Math.max(Number(offset) || 0, 0), size);
      const bytes = new Uint8Array(Math.min(FILE_PART_BYTES, size - start));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);

      return { name: basename(found), size, modifiedMs: mtimeMs, bytes: bytes.subarray(0, bytesRead) };
    } finally {
      await handle.close();
    }
  };
}
