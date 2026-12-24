import { useRef, useState } from 'preact/hooks';
import type { BlockNoteEditor } from '@blocknote/core';
import type { Actor } from '../../../../shared/actor';
import type { Artifact } from '../../../../shared/ipc';
import { pendingCount } from '../../../../shared/outline';
import { joinTitle, NO_TITLE, splitTitle, type Title } from '../../../../shared/doc-title';
import { pairedState, readStoreBlocks } from '../doc-editor/block-sync';
import { applyMarkdown, toMarkdown, wordedBlockIds } from '../doc-editor/markdown';
import { withoutClaimLock } from '../doc-editor/claim-lock';
import type { schema } from '../doc-editor/schema';
import { revealChanges } from './reveal-changes';
import { titleToFocus } from '../editor-state';
import { focusedPaneId } from '@/state/pane-workspace';
import { createSynced, hasUnsavedTyping, type Synced } from './synced';
import type { DocLayout } from './use-doc-layout';
import { useCommentsStore } from '@/components/pane-view';

export type DocEditor = BlockNoteEditor<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>;
export type DocContent = ReturnType<typeof useDocContent>;

/** The title, held apart from the editor's body. It is in a ref, which a save reads at once, and drawn from state. */
function useDocTitle(editor: DocEditor) {
  const heading = useRef<Title>(NO_TITLE);
  const [title, setTitleShown] = useState<Title>(NO_TITLE);

  const setTitle = (next: Title) => {
    heading.current = next;
    setTitleShown(next);
  };

  /** The whole document as it stands, title and body as one text. Both are taken now, before any waiting. */
  const read = () => {
    const now = heading.current;

    // Typed as a promise, but the editor can hand its markdown back at once.
    return Promise.resolve(toMarkdown(editor)).then((body) => joinTitle(now, body));
  };

  /** The IDs of the editor's blocks that have words: a save takes them with the text. */
  const readIds = () => wordedBlockIds(editor.document);

  return { title, setTitle, read, readIds };
}

/** A document the user has just made: its title takes the cursor, in the split pane in use if it is open in two. */
function focusNewTitle(body: HTMLElement | null, docId: number) {
  const paneId = body?.closest<HTMLElement>('[data-pane]')?.dataset.pane;
  if (titleToFocus.value === docId && (!paneId || paneId === focusedPaneId.peek())) {
    titleToFocus.value = null;
    body?.querySelector<HTMLElement>('[data-doc-title]')?.focus();
  }
}

/** The stored document as the editor shows it, and the way to bring the editor to a newer one. */
export function useDocContent(editor: DocEditor, layout: DocLayout) {
  const { loadComments } = useCommentsStore();
  const [has, setHas] = useState(false);
  // Who made the text just loaded: its edits and the 'edited above/below' note are signed by that actor.
  const [who, setWho] = useState<Actor>('persona');
  const sync = useRef<Synced>(createSynced());
  const [saveError, setSaveError] = useState('');
  const failed = useRef(false); // the last save did not reach the store: the next flush tries again
  const streaming = useRef(false); // a draft section has been laid over the document since the last real load
  const seq = useRef(0); // orders concurrent loads so an older one never lands after a newer one
  const [pending, setPending] = useState(0);
  const { title, setTitle, read, readIds } = useDocTitle(editor);

  /** `isForced` shows the document even when the editor already has its text: for the block IDs, which the store may have named differently. */
  const show = async (artifact: Artifact | null, isForced = false) => {
    if (artifact) {
      setWho(artifact.actor);
    }

    setHas(!!artifact);
    const synced = sync.current;
    if (!artifact) {
      Object.assign(synced, { text: '', stored: '', version: 0, blocks: null, titleId: null });
      withoutClaimLock(() => editor.replaceBlocks(editor.document, [{ type: 'paragraph' }]));
      setTitle(NO_TITLE);

      return;
    }

    if (!isForced && artifact.markdown === synced.stored && artifact.version === synced.version && !streaming.current) {
      return;
    }

    const first = !synced.text;
    // Only a new version is the agent's writing; a rename or a reload is not marked.
    const wrote = !first && artifact.version > synced.version;
    const mine = ++seq.current;
    // Never laid over unsaved typing: the save that is due merges the two, then shows the result.
    const next = splitTitle(artifact.markdown);
    const store = readStoreBlocks(artifact.blocks ?? []);
    const changed = await applyMarkdown(editor, next.body, async () => mine !== seq.current || (await hasUnsavedTyping(read, synced)), store.bodyIds);
    if (changed === null) {
      return;
    }

    setTitle(next.title);
    // Comments only move their anchors against their own document.
    if (layout.body.current) {
      layout.body.current.dataset.shownDoc = String(artifact.id);
    }

    const streamed = streaming.current;
    streaming.current = false;
    setPending(pendingCount(artifact.markdown));
    synced.stored = artifact.markdown;
    synced.version = artifact.version;
    Object.assign(synced, pairedState(store, wordedBlockIds(editor.document))); // paired: saves send only the blocks that changed
    // What the editor now holds counts as saved, so applying the agent's text never saves back over a newer write.
    synced.text = await read();
    requestAnimationFrame(() => {
      if (wrote) {
        layout.highlight(changed);
      }

      layout.measure();
      focusNewTitle(layout.body.current, artifact.id);

      if (first || !changed.length) {
        return;
      }

      revealChanges(editor, changed, { body: layout.body, manual: layout.manual, streamed });
    });
  };

  return { has, who, sync, saveError, setSaveError, failed, streaming, seq, pending, show, title, setTitle, read, readIds, loadComments };
}
