import { useEffect, useRef } from 'preact/hooks';
import { api } from '@/api';
import { createSynced } from './synced';
import { onDocSaved } from '../editor-state';
import type { DocContent } from './use-doc-content';
import type { DocLayout } from './use-doc-layout';

type Options = { content: DocContent; layout: DocLayout; id: string | null; docId: number; tick: number };

/** Load when the task or document changes, and whenever the agent touches the documents. */
export function useDocLoad({ content, layout, id, docId, tick }: Options) {
  const shownFor = useRef('');

  useEffect(() => {
    if (!id) {
      return void content.show(null);
    }

    let dead = false;
    const key = `${id}:${docId}`;
    if (shownFor.current !== key) {
      shownFor.current = key;
      content.sync.current = createSynced();
      content.failed.current = false;
      content.setSaveError('');
      content.streaming.current = false;
      layout.fresh.current.clear();
    }

    void api.artifacts.get(id, docId).then((artifact) => {
      if (!dead) {
        void content.show(artifact);
      }
    });

    return () => void (dead = true);
    // oxlint-disable-next-line react/exhaustive-deps -- `show` is a new function every render; reload only for another document or version tick
  }, [id, docId, tick]);

  // The same document saved in another split pane: show what it saved. Unsaved typing here is merged by its own save, never replaced.
  const show = useRef(content.show);
  show.current = content.show;
  useEffect(
    () =>
      onDocSaved((threadId, savedDocId, savedBy) => {
        if (threadId === id && savedDocId === docId && savedBy !== content.sync) {
          void api.artifacts.get(threadId, savedDocId).then((artifact) => show.current(artifact));
        }
      }),
    [id, docId, content.sync]
  );
}
