import { useEffect, useState } from 'preact/hooks';
import { addFiles } from '@/attachments';

/** A file dropped anywhere in the window attaches to the message, rather than navigating the window to it. */
export function useWindowFileDrop() {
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

      if ((e.target as HTMLElement).closest?.('[data-attach-zone]')) {
        return;
      }

      void addFiles([...e.dataTransfer.files]);
    };

    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);

    return () => {
      window.removeEventListener('dragover', over);

      return window.removeEventListener('drop', drop);
    };
  }, []);
}

/** The composer's own drop target: whether files are over it, and the handlers that say so. */
export function useComposerDrop() {
  const [isOver, setIsOver] = useState(false);
  const dropHandlers = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) {
        return;
      }

      e.preventDefault();
      setIsOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) {
        setIsOver(false);
      }
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) {
        return;
      }

      e.preventDefault();
      setIsOver(false);
      void addFiles([...e.dataTransfer.files]);
    }
  };

  return { isOver, dropHandlers };
}
