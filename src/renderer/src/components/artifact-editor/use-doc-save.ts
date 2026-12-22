import { useEffect, useRef } from 'preact/hooks';
import { onFlushEditors } from '../editor-state';
import { queueSave } from './save-document';
import type { DocContent, DocEditor } from './use-doc-content';

type Options = { editor: DocEditor; content: DocContent; id: string | null; docId: number };

/** Saves the user's typing. Returns what the editor calls on each change. */
export function useDocSave({ editor, content, id, docId }: Options) {
  const timer = useRef<number | undefined>(undefined);

  const save = () => {
    clearTimeout(timer.current);
    timer.current = undefined;

    return queueSave(editor, content, id, docId);
  };

  // Typing not yet saved is written before the agent can read or change the document, and when leaving the document or task.
  useEffect(() => {
    const flush = () => (timer.current !== undefined || content.failed.current ? save() : content.sync.current.saving);
    const off = onFlushEditors(flush);

    return () => {
      off();
      void flush();
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `save` is a new function every render; the flush is registered once per document
  }, [id, docId, content.has]);

  return () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), 600);
  };
}
