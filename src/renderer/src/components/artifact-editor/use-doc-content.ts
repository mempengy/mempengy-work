import { useRef, useState } from 'preact/hooks';
import type { BlockNoteEditor } from '@blocknote/core';
import type { Actor } from '../../../../shared/actor';
import type { Artifact } from '../../../../shared/ipc';
import { pendingCount } from '../../../../shared/outline';
import { currentDoc } from '../doc-comments';
import { applyMarkdown, toMarkdown } from '../doc-editor/markdown';
import type { schema } from '../doc-editor/schema';
import { revealChanges } from './reveal-changes';
import { createSynced, hasUnsavedTyping, type Synced } from './synced';
import type { DocLayout } from './use-doc-layout';

export type DocEditor = BlockNoteEditor<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>;
export type DocContent = ReturnType<typeof useDocContent>;

/** The stored document as the editor shows it, and the way to bring the editor to a newer one. */
export function useDocContent(editor: DocEditor, layout: DocLayout) {
  const [has, setHas] = useState(false);
  // Who made the text just loaded: its edits and the 'edited above/below' note are signed by that actor.
  const [who, setWho] = useState<Actor>('persona');
  const sync = useRef<Synced>(createSynced());
  const [saveError, setSaveError] = useState('');
  const failed = useRef(false); // the last save did not reach the store: the next flush tries again
  const streaming = useRef(false); // a draft section has been laid over the document since the last real load
  const seq = useRef(0); // orders concurrent loads so an older one never lands after a newer one
  const [pending, setPending] = useState(0);

  const show = async (artifact: Artifact | null) => {
    currentDoc.value = artifact?.id ?? null;
    if (artifact) {
      setWho(artifact.actor);
    }

    setHas(!!artifact);
    const synced = sync.current;
    if (!artifact) {
      Object.assign(synced, { text: '', stored: '', version: 0 });
      editor.replaceBlocks(editor.document, [{ type: 'paragraph' }]);

      return;
    }

    if (artifact.markdown === synced.stored && artifact.version === synced.version && !streaming.current) {
      return;
    }

    const first = !synced.text;
    // Only a new version is the agent's writing; a rename or a reload is not marked.
    const wrote = !first && artifact.version > synced.version;
    const mine = ++seq.current;
    // Never laid over unsaved typing: the save that is due merges the two, then shows the result.
    const changed = await applyMarkdown(editor, artifact.markdown, async () => mine !== seq.current || (await hasUnsavedTyping(editor, synced)));
    if (changed === null) {
      return;
    }

    const streamed = streaming.current;
    streaming.current = false;
    setPending(pendingCount(artifact.markdown));
    synced.stored = artifact.markdown;
    synced.version = artifact.version;
    // What the editor now holds counts as saved, so applying the agent's text never saves back over a newer write.
    synced.text = await toMarkdown(editor);
    requestAnimationFrame(() => {
      if (wrote) {
        layout.highlight(changed);
      }

      layout.measure();
      if (first || !changed.length) {
        return;
      }

      revealChanges(editor, changed, { body: layout.body, manual: layout.manual, streamed });
    });
  };

  return { has, who, sync, saveError, setSaveError, failed, streaming, seq, pending, show };
}
