import { useEffect, useState } from 'preact/hooks';
import { ipcErrorMessage } from '@mempengy/feature-api/renderer';
import type { GitRefsResult } from '@mempengy/shared/features/code-review/common/types';
import { folderName } from './codeFolders';
import { friendlyGitError } from './gitErrors';
import { reviewApi } from './state';

/** The branches and tags of a folder's repository, or why they could not be read. */
export function useGitRefs(folder: string): { refs: GitRefsResult | null; error: string | null } {
  const [refs, setRefs] = useState<GitRefsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!folder) {
      setRefs(null);

      return;
    }

    let isCancelled = false;
    setError(null);
    void reviewApi
      .listGitRefs(folder)
      .then((loaded) => !isCancelled && setRefs(loaded))
      .catch((e) => {
        if (!isCancelled) {
          setRefs(null);
          setError(friendlyGitError(ipcErrorMessage(e), folderName(folder)));
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [folder]);

  return { refs, error };
}
