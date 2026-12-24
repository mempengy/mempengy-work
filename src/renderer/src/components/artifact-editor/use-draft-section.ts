import { useEffect } from 'preact/hooks';
import { liveSections } from '@/agent';
import { fillSection } from '../../../../shared/outline';
import { splitTitle } from '../../../../shared/doc-title';
import { fadeWords } from '../doc-editor/fade';
import { applyMarkdown } from '../doc-editor/markdown';
import { hasUnsavedTyping } from './synced';
import type { DocContent, DocEditor } from './use-doc-content';
import type { DocLayout } from './use-doc-layout';

type Options = { editor: DocEditor; content: DocContent; layout: DocLayout; id: string | null; docId: number };

/**
 * A section the agent is still writing: lay its text so far over the stored document. The store's text stays as it is until the
 * finished write replaces it.
 */
export function useDraftSection({ editor, content, layout, id, docId }: Options) {
  const draftDoc = id ? liveSections.value[id] : undefined;

  useEffect(() => {
    if (!draftDoc) {
      return;
    }

    const synced = content.sync.current;
    if ((draftDoc.artifactId && draftDoc.artifactId !== docId) || !synced.stored) {
      return;
    }

    // Only whole words are shown, as in the chat; the last, possibly half-typed word waits for the next update.
    const text = draftDoc.markdown.replace(/\S+$/, '');
    if (!text.trim()) {
      return;
    }

    let md: string;
    try {
      md = fillSection(synced.stored, draftDoc.heading, text);
    } catch {
      return; // the heading is not pending (yet): show nothing until the real write lands
    }

    const mine = ++content.seq.current;
    const next = splitTitle(md);
    void applyMarkdown(editor, next.body, async () => mine !== content.seq.current || (await hasUnsavedTyping(content.read, synced))).then(async (changed) => {
      if (changed === null) {
        return;
      }

      content.streaming.current = true;
      content.setTitle(next.title);
      synced.text = await content.read(); // counts as saved, so it is never written back
      requestAnimationFrame(() => {
        layout.highlight(changed);
        layout.measure();
        fadeWords(editor, changed);
        if (layout.manual.current || !changed.length) {
          return;
        }

        layout.body.current?.querySelector<HTMLElement>(`[data-id="${changed[changed.length - 1].id}"]`)?.scrollIntoView({ block: 'nearest' });
      });
    });
    // oxlint-disable-next-line react/exhaustive-deps -- runs only for a new draft; the rest is checked inside
  }, [draftDoc]);
}
