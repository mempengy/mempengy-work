import { splitBlocks } from '../../src/shared/block-merge';
import { diffTextBlocks } from '../../src/shared/block-write';
import { newBlockId } from '../../src/main/doc-blocks';
import type { ArtifactStore } from '../../src/main/artifacts';

/**
 * A user's edit of a document, as the editor would send it: the new text split into blocks, each paired with the stored block it
 * continues. A block with the same words keeps its ID; between two such blocks, the ones left over are paired in order.
 */
export async function saveText(store: ArtifactStore, threadId: string, docId: number, markdown: string) {
  const stored = (await store.listBlocks(threadId, docId));
  const incoming = splitBlocks(markdown);
  const ids: (string | undefined)[] = incoming.map(() => undefined);
  const taken = new Set<string>();
  incoming.forEach((block, i) => {
    const same = stored.find((old) => !taken.has(old.id) && old.text === block.text);
    if (same) {
      ids[i] = same.id;
      taken.add(same.id);
    }
  });
  let at = 0;
  incoming.forEach((_, i) => {
    if (ids[i]) {
      at = stored.findIndex((old) => old.id === ids[i]) + 1;

      return;
    }

    while (at < stored.length && taken.has(stored[at].id)) {
      at++;
    }

    if (at < stored.length) {
      ids[i] = stored[at].id;
      taken.add(stored[at].id);
      at++;
    }
  });
  const after = incoming.map((block, i) => ({ id: ids[i] ?? newBlockId(), text: block.text, tight: block.tight }));

  return (await store.saveBlocks(threadId, docId, diffTextBlocks(stored, after)));
}
