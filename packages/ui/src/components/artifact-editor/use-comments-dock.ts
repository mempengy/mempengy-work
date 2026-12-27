import { useEffect } from 'preact/hooks';
import { fitsSideColumns } from '../comments/dock';
import { useCommentsStore } from '@/components/pane-view';

/** Tells the comments whether this pane has room for them beside the text. Returns whether the column is on screen. */
export function useCommentsDock(paneWidth: number) {
  const { commentsDocked, commentsShown } = useCommentsStore();
  const isDocked = fitsSideColumns(paneWidth);

  useEffect(() => {
    commentsDocked.value = isDocked;

    return () => void (commentsDocked.value = false);
  }, [isDocked, commentsDocked]);

  return isDocked && commentsShown.value;
}
