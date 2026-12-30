import { useEffect, useState, type DragEvent as ReactDragEvent } from 'react';
import { addFiles } from '@/attachments';
import { useComposerKey, usePaneContext, type PaneContextValue } from '@/pane-context';

/** Whether this pane's composer takes a drop that landed outside every composer: the pane under it, or else the focused one. */
function isDropForPane(target: EventTarget | null, pane: PaneContextValue | null) {
  const under = (target as HTMLElement | null)?.closest?.('[data-pane]')?.getAttribute('data-pane');
  if (!pane) {
    return true;
  }

  return under ? under === pane.paneId : pane.isFocused;
}

/** A file dropped anywhere in the window attaches to a message, rather than navigating the window to it. */
export function useWindowFileDrop() {
  const key = useComposerKey();
  const pane = usePaneContext();

  useEffect(() => {
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => isFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) {
        return;
      }

      e.preventDefault();
      if (!e.dataTransfer?.files.length) {
        return;
      }

      if ((e.target as HTMLElement).closest?.('[data-attach-zone]') || !isDropForPane(e.target, pane)) {
        return;
      }

      void addFiles(key, [...e.dataTransfer.files]);
    };

    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);

    return () => {
      window.removeEventListener('dragover', over);

      return window.removeEventListener('drop', drop);
    };
  }, [key, pane]);
}

/** The composer's own drop target: whether files are over it, and the handlers that say so. */
export function useComposerDrop() {
  const key = useComposerKey();
  const [isOver, setIsOver] = useState(false);
  const dropHandlers = {
    onDragOver: (e: ReactDragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) {
        return;
      }

      e.preventDefault();
      setIsOver(true);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) {
        setIsOver(false);
      }
    },
    onDrop: (e: ReactDragEvent) => {
      if (!e.dataTransfer?.files.length) {
        return;
      }

      e.preventDefault();
      setIsOver(false);
      void addFiles(key, [...e.dataTransfer.files]);
    }
  };

  return { isOver, dropHandlers };
}
