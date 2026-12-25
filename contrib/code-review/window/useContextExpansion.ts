import { useCallback, useState } from 'preact/hooks';
import { ipcErrorMessage, notice } from '../../../src/feature-api/renderer';
import type { PreparedHunk } from './diffRows';
import { growFill, NO_FILL, type ExpandDirection, type GapFill } from './contextLines';
import { reviewApi } from './state';

export type ExpandStatus = 'idle' | 'loading' | 'unavailable';

/**
 * Opens the unchanged lines between hunks. The file is read once, the first time anything is opened, and every later
 * step is taken from it. When the file cannot be read, the gaps stay closed and say so.
 */
export function useContextExpansion(sessionId: string, filePath: string, getHunks: () => PreparedHunk[]) {
  const [fills, setFills] = useState<ReadonlyMap<number, GapFill>>(new Map());
  const [fileLines, setFileLines] = useState<string[] | null>(null);
  const [status, setStatus] = useState<ExpandStatus>('idle');

  const expand = useCallback(
    async (hunkIndex: number, direction: ExpandDirection) => {
      let lines = fileLines;
      if (!lines) {
        setStatus('loading');
        try {
          lines = await reviewApi.readFileLines({ sessionId, filePath });
        } catch (e) {
          notice.value = ipcErrorMessage(e);
        }

        if (!lines) {
          setStatus('unavailable');

          return;
        }

        setFileLines(lines);
      }

      setStatus('idle');
      setFills((previous) => {
        const next = new Map(previous);
        next.set(hunkIndex, growFill(getHunks()[hunkIndex], previous.get(hunkIndex) ?? NO_FILL, direction));

        return next;
      });
    },
    [fileLines, sessionId, filePath, getHunks]
  );

  const collapse = useCallback((hunkIndex: number) => {
    setFills((previous) => {
      const next = new Map(previous);
      next.delete(hunkIndex);

      return next;
    });
  }, []);

  return { fills, fileLines, status, expand, collapse };
}
