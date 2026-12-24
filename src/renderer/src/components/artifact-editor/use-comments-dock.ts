import { useEffect } from 'preact/hooks';
import { fitsSideColumns } from '../comments/dock';
import { commentsDocked, commentsShown } from '../comments/store';

/** Tells the comments whether this pane has room for them beside the text. Returns whether the column is on screen. */
export function useCommentsDock(paneWidth: number) {
  const isDocked = fitsSideColumns(paneWidth);

  useEffect(() => {
    commentsDocked.value = isDocked;

    return () => void (commentsDocked.value = false);
  }, [isDocked]);

  return isDocked && commentsShown.value;
}
