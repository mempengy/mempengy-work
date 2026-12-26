import type { ArtifactStore } from '../../src/main/artifacts';
import type { BlockWrite } from '../../src/shared/block-write';

/** One change of words inside a document, the way an agent's `replace` makes it: the words are in one block, once. */
export interface Replacement {
  oldText: string;
  newText: string;
}

/** An agent's `replace` operations on a document, found by their words instead of by block ID. */
export async function editText(store: ArtifactStore, threadId: string, docId: number | undefined, edits: Replacement[]) {
  const blocks = (await store.listBlocks(threadId, docId));
  const texts = new Map(blocks.map((block) => [block.id, block.text]));
  const writes: BlockWrite[] = [];
  for (const { oldText, newText } of edits) {
    const holders = blocks.filter((block) => (texts.get(block.id) ?? '').includes(oldText));
    if (holders.length !== 1) {
      throw new Error(holders.length ? `old_text matches ${holders.length} blocks.` : 'old_text was not found.');
    }

    const next = (texts.get(holders[0].id) ?? '').replace(oldText, () => newText);
    texts.set(holders[0].id, next);
    writes.push({ kind: 'update', id: holders[0].id, text: next, tight: holders[0].tight });
  }

  return (await store.applyBlocks(threadId, docId, writes));
}

type Call = (name: string, args: Record<string, unknown>, thread: string) => Promise<string>;

/** The `artifact_block` call that replaces words inside the one block they are in, as an agent would make it after reading. */
export async function replaceByTool(
  call: Call,
  store: ArtifactStore,
  { threadId, docId, thread }: { threadId: string; docId: number; thread: string },
  edit: Replacement
) {
  const holder = (await store.listBlocks(threadId, docId)).find((block) => block.text.includes(edit.oldText));
  if (!holder) {
    return Promise.resolve('Error: old_text was not found.');
  }

  return call(
    'artifact_block',
    {
      artifact_id: docId,
      base_revision: (await store.get(threadId, docId))!.revision,
      operations: [{ op: 'replace', block_id: holder.id, old_text: edit.oldText, new_text: edit.newText }]
    },
    thread
  );
}
