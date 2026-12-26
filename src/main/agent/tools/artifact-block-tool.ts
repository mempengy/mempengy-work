import { tool } from 'langchain';
import { z } from 'zod';
import { docLinkMarker } from '../../../shared/doc-link';
import { splitBlocks } from '../../../shared/block-merge';
import type { BlockWrite } from '../../../shared/block-write';
import { newBlockId } from '../../doc-blocks';
import { headingOf } from '../../../shared/block-ids';
import { safe } from './tool-helpers';
import { idArg } from './artifact-args';
import { renameNote, type ArtifactSession } from './artifact-session';

const afterArg = z.string().nullable().describe('The ID of the block to go below, or null for the very top.');

const operationArg = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('insert'),
    after: afterArg,
    markdown: z.string().describe('The new text. Several paragraphs, list items or headings become several blocks.')
  }),
  z.object({ op: z.literal('update'), block_id: z.string(), markdown: z.string().describe('The whole new text of this block.') }),
  z.object({
    op: z.literal('replace'),
    block_id: z.string(),
    old_text: z.string().describe('Exact words inside this block. They must appear in this block exactly once.'),
    new_text: z.string().describe('What to put there.')
  }),
  z.object({ op: z.literal('delete'), block_id: z.string() }),
  z.object({ op: z.literal('move'), block_id: z.string(), after: afterArg })
]);

type Operation = z.infer<typeof operationArg>;

/** Words changed inside one block: they must be in that block, once. Throws a message the model can act on. */
function replaceIn(text: string, { block_id: id, old_text: oldText, new_text: newText }: Extract<Operation, { op: 'replace' }>): string {
  if (!oldText) {
    throw new Error(`old_text for block ${id} must not be empty.`);
  }

  const occurrences = text.split(oldText).length - 1;
  if (occurrences === 0) {
    throw new Error(`old_text was not found in block ${id}. Copy it exactly from the block as artifact_read shows it, or use update.`);
  }

  if (occurrences > 1) {
    throw new Error(`old_text is in block ${id} ${occurrences} times. Include more of the block around it, or use update.`);
  }

  return text.replace(oldText, () => newText);
}

/**
 * The block writes the operations stand for, in order. A `replace` is applied to the block's text as the operations before it left
 * it, and is written as an update of that block.
 */
function writesFor(operations: Operation[], blocks: { id: string; text: string }[]): BlockWrite[] {
  const texts = new Map(blocks.map((block) => [block.id, block.text]));

  return operations.flatMap((operation) => {
    if (operation.op === 'replace') {
      const text = texts.get(operation.block_id);
      if (text === undefined) {
        throw new Error(`There is no block ${operation.block_id}.`);
      }

      const next = replaceIn(text, operation);
      texts.set(operation.block_id, next);

      return writesOf({ op: 'update', block_id: operation.block_id, markdown: next });
    }

    if (operation.op === 'update') {
      texts.set(operation.block_id, operation.markdown);
    }

    return writesOf(operation);
  });
}

/** The block writes an operation stands for. Text of several blocks becomes several, each placed below the one before. */
function writesOf(operation: Exclude<Operation, { op: 'replace' }>): BlockWrite[] {
  if (operation.op === 'delete') {
    return [{ kind: 'delete', id: operation.block_id }];
  }

  if (operation.op === 'move') {
    return [{ kind: 'move', id: operation.block_id, after: operation.after }];
  }

  const pieces = splitBlocks(operation.markdown);
  if (!pieces.length) {
    throw new Error(operation.op === 'update' ? `Block ${operation.block_id} has no text to write: use delete to remove it.` : 'There is no text to insert.');
  }

  if (operation.op === 'update') {
    const [first, ...rest] = pieces;
    const writes: BlockWrite[] = [{ kind: 'update', id: operation.block_id, text: first.text, tight: first.tight }];

    return [...writes, ...insertsAfter(operation.block_id, rest)];
  }

  return insertsAfter(operation.after, pieces);
}

function insertsAfter(after: string | null, pieces: { text: string; tight: boolean }[]): BlockWrite[] {
  const writes: BlockWrite[] = [];
  let above = after;
  for (const piece of pieces) {
    const id = newBlockId();
    writes.push({ kind: 'insert', id, after: above, text: piece.text, tight: piece.tight });
    above = id;
  }

  return writes;
}

/** The document's name is its first block, a level 1 heading: it stays first, and is changed with artifact_rename or an update. */
function assertTitleStays(blocks: { id: string; text: string }[], operations: Operation[]) {
  const title = headingOf(blocks[0]?.text ?? '')?.level === 1 ? blocks[0] : undefined;
  for (const operation of operations) {
    if (title && 'block_id' in operation && operation.block_id === title.id && (operation.op === 'delete' || operation.op === 'move')) {
      throw new Error('The first block is the name of the document: it stays where it is. Change its text with update, or use artifact_rename.');
    }

    if (title && (operation.op === 'insert' || operation.op === 'move') && operation.after === null) {
      throw new Error('Nothing goes above the first block, which is the name of the document. Insert below it.');
    }
  }
}

/** Changes a document block by block, by ID: only the blocks named are touched, so what the user or another agent wrote elsewhere stays. */
export function artifactBlockTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, lintNote, guard } = session;

  return tool(
    safe(async ({ artifact_id, base_revision, operations }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = (await store.resolve(taskId, artifact_id));
      if (!artifact) {
        throw new Error('There is no artifact yet.');
      }

      if (artifact.kind !== 'doc') {
        throw new Error(`Artifact #${artifact.id} "${artifact.title}" is a ${artifact.kind} artifact; only documents have blocks.`);
      }

      const blocks = (await store.listBlocks(taskId, artifact.id));
      assertTitleStays(blocks, operations);
      const lost = session.lostComments();
      const next = (await store.applyBlocks(taskId, artifact.id, writesFor(operations, blocks), {
        actor: actorFor(cfg),
        baseRevision: base_revision,
        onLost: lost.onLost
      }));
      (await guard.takeChanged(cfg, artifact.markdown, next));

      return `Changed ${operations.length} ${operations.length === 1 ? 'block' : 'blocks'} of artifact #${next.id} (version ${next.version}, revision ${next.revision}).${renameNote(artifact.title, next.title)} Link it in chat with ${docLinkMarker(next.id, next.title)} on its own line.${lost.note()}${await lintNote(taskId, next)}`;
    }),
    {
      name: 'artifact_block',
      description:
        'Change a document by its blocks, each named by the [ID] artifact_read shows. This is the only way to change a document that exists. A block is a heading, a paragraph, a table, a code fence, or one list item with what is nested under it. Put every change you have in one call, as a list of operations: replace (exact words inside one block, for a small change), update (the whole new text of a block), insert (below a block ID, or null for the top), delete, move (below another block ID). Only the blocks you name are touched, so the rest of the document may have changed since you read it. A block that was changed after base_revision is refused, and nothing is written: read it again and retry. The first block is the name of the document.',
      schema: z.object({
        artifact_id: idArg,
        base_revision: z.number().int().describe('The revision artifact_read showed when you read the blocks.'),
        operations: z.array(operationArg).min(1)
      })
    }
  );
}
