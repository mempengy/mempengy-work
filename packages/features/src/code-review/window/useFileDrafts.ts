import { useComputed } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { pendingDraftBoxes, type PendingDraftBox } from './state';

const NO_DRAFTS: PendingDraftBox[] = [];

/**
 * The drafts open on one file. The list keeps its identity while the file's own drafts do not change, so a draft opened on
 * another file does not redraw this one.
 */
export function useFileDrafts(filePath: string): PendingDraftBox[] {
  const previous = useRef<PendingDraftBox[]>(NO_DRAFTS);
  const drafts = useComputed(() => {
    const next = pendingDraftBoxes.value.filter((box) => box.filePath === filePath);
    const prior = previous.current;
    if (next.length === prior.length && next.every((box, i) => box === prior[i])) {
      return prior;
    }

    previous.current = next.length === 0 ? NO_DRAFTS : next;

    return previous.current;
  });

  return drafts.value;
}
