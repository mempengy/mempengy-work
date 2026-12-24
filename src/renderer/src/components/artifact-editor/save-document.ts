import { api } from '@/api';
import { markSeen } from '@/docs';
import { ipcErrorMessage } from '@/lib/errors';
import { activeId } from '@/state';
import { diffTextBlocks } from '../../../../shared/block-write';
import { loadComments } from '../comments/store';
import { readEditorBlocks } from '../doc-editor/block-sync';
import type { Synced } from './synced';
import type { DocContent } from './use-doc-content';

type SaveJob = { content: DocContent; synced: Synced; text: Promise<string>; ids: string[]; id: string; docId: number };

/** Writes the editor's text to the store, if it differs from what the two last agreed on. */
async function writeText({ content, synced, text, ids, id, docId }: SaveJob) {
  const md = await text;
  const from = synced.text;
  if (md === from) {
    return;
  }

  synced.text = md;
  // With the blocks paired under shared IDs only the blocks that changed are sent; otherwise the whole text is, and merged.
  const current = synced.blocks ? readEditorBlocks(md, ids, synced.titleId, () => crypto.randomUUID()) : null;
  const send =
    current && synced.blocks ? api.artifacts.saveBlocks(id, docId, diffTextBlocks(synced.blocks, current.blocks)) : api.artifacts.save(id, docId, md, from);
  const saved = await send.catch((e) => {
    synced.text = from; // try again with the next save
    throw e;
  });
  if (current && saved?.version === synced.version) {
    synced.blocks = current.blocks;
    synced.titleId = current.titleId;
  }

  if (content.sync.current === synced) {
    content.failed.current = false;
    content.setSaveError('');
    void loadComments(id, docId); // the edit may have moved what a comment is on
  }

  const list = await api.artifacts.list(id);
  if (activeId.value === id) {
    markSeen(list);
  } // the title may have followed the first heading

  if (!saved) {
    return;
  }

  // The agent wrote while the user was typing: bring its changes, now merged with the user's, into the editor.
  if (saved.version === synced.version) {
    synced.stored = saved.markdown;
    if (!current && content.sync.current === synced) {
      await content.show(saved, true); // the whole text was saved: the editor's blocks take the IDs the store gave them
    }
  } else if (content.sync.current === synced) {
    await content.show(saved);
  }
}

/** Queues a save of what the editor holds now behind the ones already running. */
export function queueSave(content: DocContent, id: string | null, docId: number) {
  const synced = content.sync.current;
  if (!id || !content.has) {
    return synced.saving;
  }

  const text = content.read(); // read now: by the time it is this save's turn the editor may show another document
  const ids = content.readIds();
  synced.saving = synced.saving
    .then(() => writeText({ content, synced, text, ids, id, docId }))
    .catch((e) => {
      console.error('Could not save the document', e);
      if (content.sync.current !== synced) {
        return;
      } // another document is open by now

      content.failed.current = synced.text !== '';
      content.setSaveError(ipcErrorMessage(e));
    });

  return synced.saving;
}
