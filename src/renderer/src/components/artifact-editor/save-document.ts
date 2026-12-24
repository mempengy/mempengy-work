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

type SendJob = { synced: Synced; md: string; from: string; ids: string[]; id: string; docId: number };

/** Sends the changed blocks if they are paired under shared IDs, else the whole text (merged against `from`). */
async function sendText({ synced, md, from, ids, id, docId }: SendJob) {
  const current = synced.blocks ? readEditorBlocks(md, ids, synced.titleId, () => crypto.randomUUID()) : null;
  const send =
    current && synced.blocks ? api.artifacts.saveBlocks(id, docId, diffTextBlocks(synced.blocks, current.blocks)) : api.artifacts.save(id, docId, md, from);
  const saved = await send.catch((e) => {
    synced.text = from; // try again with the next save
    throw e;
  });
  // The store may have named blocks differently from what was sent: then the editor takes its IDs afterwards, as after a whole-text save.
  const isPaired = !!current && saved?.blockIds?.join() === current.blocks.map((block) => block.id).join();
  if (current && isPaired && saved?.version === synced.version) {
    synced.blocks = current.blocks;
    synced.titleId = current.titleId;
  }

  return { saved, isPaired };
}

/** Writes the editor's text to the store, if it differs from what the two last agreed on. */
async function writeText({ content, synced, text, ids, id, docId }: SaveJob) {
  const md = await text;
  const from = synced.text;
  if (md === from) {
    return;
  }

  synced.text = md;
  const { saved, isPaired } = await sendText({ synced, md, from, ids, id, docId });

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
    if (!isPaired && content.sync.current === synced) {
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
