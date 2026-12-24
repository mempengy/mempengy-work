/** Between a document's Markdown and the editor's blocks. */
import { a2uiLinkMarker, parseA2UILink } from '../../../../shared/a2ui';
import { diffBlocks } from '../../../../shared/block-merge';
import { CHIP, chipMarker, chipsToMarkers, mapContent, markersToChips, type Inline } from '../../../../shared/doc-chips';
import { flowLinkMarker, parseFlowLink } from '../../../../shared/flow';
import { htmlLinkMarker, parseHtmlLink } from '../../../../shared/html';
import { escapeMarkerPipes } from '../../../../shared/inline-artifact-links';
import { withoutClaimLock } from './claim-lock';

/** The block properties read here. A block has others too, which are carried along. */
type BlockProps = Record<string, unknown> & { title?: string };

/** A block of the editor, or one parsed from Markdown, as far as this file reads it. */
export interface DocBlock {
  id?: string;
  type: string;
  props?: BlockProps;
  /** Inline pieces; a table keeps its cells in another shape, which is only passed along. */
  content?: Inline[];
  children?: DocBlock[];
}

/**
 * What is done to an editor here. The parameters are `never` so that any editor fits, whatever its schema: each call says that its
 * blocks are the editor's own.
 */
export interface MarkdownEditor {
  readonly document: unknown[];
  tryParseMarkdownToBlocks(md: string): unknown;
  replaceBlocks(remove: never, insert: never): { insertedBlocks: { id: string }[] };
  insertBlocks(blocks: never, reference: never, placement: 'before' | 'after'): { id: string }[];
  removeBlocks(remove: never): unknown;
  getTextCursorPosition?(): { block: { id: string } };
}

const sig = (block: DocBlock): string => JSON.stringify([block.type, block.props, block.content, (block.children ?? []).map(sig)]);

/** A block that just changed, and how much of its text was already there (that part is not faded again). */
export interface Changed {
  id: string;
  from: number;
  plain: boolean; // flowing text we can fade word by word; tables, code and the like are not
}

const partText = (part: Inline): string => {
  if (typeof part.text === 'string') {
    return part.text;
  }

  if (part.type === CHIP) {
    return chipMarker(part);
  }

  return part.content ? (textOf({ content: part.content }) ?? '') : '';
};

const textOf = (block: { content?: unknown } | undefined): string | null =>
  Array.isArray(block?.content) ? (block.content as Inline[]).map(partText).join('') : null;

/** The blocks that are a link to another artifact, each a paragraph holding only its marker in Markdown. */
const LINK_BLOCKS = [
  { type: 'flowLink', idProp: 'flowId', parse: parseFlowLink, marker: flowLinkMarker },
  { type: 'a2uiLink', idProp: 'a2uiId', parse: parseA2UILink, marker: a2uiLinkMarker },
  { type: 'htmlLink', idProp: 'htmlId', parse: parseHtmlLink, marker: htmlLinkMarker }
];

const EMPTY_HEADING = 'pengy-empty-heading';

/**
 * The editor's reader takes a heading with no words for the text "#". Each one outside fenced code is given a stand-in to be read
 * with, which blocksIn takes out again.
 */
export const markEmptyHeadings = (markdown: string) =>
  markdown.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$|^(#{1,6})[ \t]*$/gm, (whole, _fence, marks?: string) => (marks ? `${marks} ${EMPTY_HEADING}` : whole));

/** The custom block a parsed block stands for, or null when it is an ordinary one. */
function toCustomBlock(block: DocBlock, children: DocBlock[] | undefined): DocBlock | null {
  if (block.type === 'codeBlock' && String(block.props?.language ?? '').toLowerCase() === 'mermaid') {
    return { type: 'mermaid', props: { code: textOf(block) ?? '' }, children };
  }

  if (block.type === 'heading' && textOf(block) === EMPTY_HEADING) {
    return { ...block, content: [], children };
  }

  if (block.type !== 'paragraph') {
    return null;
  }

  const text = textOf(block) ?? '';
  for (const { type, idProp, parse } of LINK_BLOCKS) {
    const link = parse(text);
    if (link) {
      return { type, props: { [idProp]: String(link.id), title: link.title }, children };
    }
  }

  return null;
}

/** Convert markdown-parsed blocks so ```mermaid, [[flow:...]], [[a2ui:...]], and [[html:...]] render as custom blocks. */
export function blocksIn(blocks: DocBlock[]): DocBlock[] {
  return blocks.map((block) => {
    const children = Array.isArray(block.children) && block.children.length ? blocksIn(block.children) : block.children;
    const custom = toCustomBlock(block, children);
    if (custom) {
      return custom;
    }

    const content = block.type === 'codeBlock' ? block.content : (mapContent(block.content, markersToChips) as Inline[] | undefined);

    return { ...block, content, children };
  });
}

const textContent = (text: string): Inline[] => [{ type: 'text', text, styles: {} }];

/** Convert custom blocks back to standard blocks so blocksToMarkdownLossy preserves them losslessly. */
export function blocksOut(blocks: DocBlock[]): DocBlock[] {
  return blocks.map((block) => {
    const children = Array.isArray(block.children) && block.children.length ? blocksOut(block.children) : block.children;
    if (block.type === 'mermaid') {
      return { type: 'codeBlock', props: { language: 'mermaid' }, content: textContent(String(block.props?.code ?? '')), children };
    }

    const link = LINK_BLOCKS.find((candidate) => candidate.type === block.type);
    if (link) {
      const id = Number(block.props?.[link.idProp]);
      const text = id > 0 ? link.marker(id, block.props?.title) : '';

      return { type: 'paragraph', content: textContent(text), children };
    }

    return { ...block, content: mapContent(block.content, chipsToMarkers) as Inline[] | undefined, children };
  });
}

const readMarkdown = async (editor: Pick<MarkdownEditor, 'tryParseMarkdownToBlocks'>, md: string) =>
  blocksIn((await editor.tryParseMarkdownToBlocks(escapeMarkerPipes(markEmptyHeadings(md)))) as DocBlock[]);

export const toMarkdown = (editor: { readonly document: unknown[]; blocksToMarkdownLossy(blocks: never): string | Promise<string> }) =>
  editor.blocksToMarkdownLossy(blocksOut(editor.document as DocBlock[]) as never) as Promise<string>;

const emptyLine = (block: DocBlock) => block.type === 'paragraph' && !textOf(block) && !block.children?.length;

/** The IDs of the editor's blocks that have words: the ones the store has a block for, in order. */
export const wordedBlockIds = (document: unknown[]): string[] => (document as DocBlock[]).filter((block) => !emptyLine(block)).map((block) => block.id ?? '');

/**
 * Bring the editor to new markdown by replacing only the blocks that changed, so the cursor, selection and
 * scroll stay where they are while the agent writes. Returns the blocks that changed, or null when `stale` says

 * the editor moved on while the markdown was being read (a newer version arrived, or the user typed).
 * With `ids` (the store's IDs of the blocks of `md`, in order) the blocks come in under those IDs, and a block already there that has
 * another ID is given the store's, unless the cursor is in it: the editor and the store then name each block alike.
 */
export async function applyMarkdown(editor: MarkdownEditor, md: string, stale: () => Promise<boolean>, ids?: string[]): Promise<Changed[] | null> {
  const parsed = await readMarkdown(editor, md);
  const next = ids && ids.length === parsed.length ? parsed.map((block, i) => ({ ...block, id: ids[i] })) : parsed;
  if (await stale()) {
    return null;
  }

  const cur = editor.document as DocBlock[];
  // Markdown has no empty lines to keep, so the ones in the editor (where the user is about to type) are left alone.
  const hunks = diffBlocks(cur, next, (before, after) => sig(before) === sig(after)).filter(
    (hunk) => hunk.insert.length || !cur.slice(hunk.from, hunk.to).every(emptyLine)
  );
  const changed: Changed[] = [];
  // Last first, so the positions of the earlier runs still hold.
  withoutClaimLock(() => {
    for (const hunk of hunks.reverse()) {
      const old = cur.slice(hunk.from, hunk.to);
      let added: { id: string }[] = [];
      if (old.length && hunk.insert.length) {
        added = editor.replaceBlocks(old as never, hunk.insert as never).insertedBlocks;
      } else if (hunk.insert.length) {
        added = editor.insertBlocks(hunk.insert as never, (cur[hunk.from - 1] ?? cur[0]) as never, hunk.from ? 'after' : 'before');
      } else {
        editor.removeBlocks(old as never);
      }

      changed.unshift(
        ...added.map((blk, i): Changed => {
          const now = textOf(hunk.insert[i]);
          const was = textOf(old[i]);

          return {
            id: blk.id,
            plain: now !== null,
            from: now !== null && was && now.startsWith(was) && hunk.insert[i].type === old[i].type ? was.length : 0
          };
        })
      );
    }

    if (ids?.length === next.length) {
      adoptIds(editor, ids);
    }
  });

  return changed;
}

/** Gives the editor's blocks that have words the IDs in `ids`, leaving the one the cursor is in. */
function adoptIds(editor: MarkdownEditor, ids: string[]) {
  const worded = (editor.document as DocBlock[]).filter((block) => !emptyLine(block));
  if (worded.length !== ids.length) {
    return;
  }

  const cursorId = editor.getTextCursorPosition?.().block.id;
  worded.forEach((block, i) => {
    if (block.id !== ids[i] && block.id !== cursorId) {
      editor.replaceBlocks([block] as never, [{ ...block, id: ids[i] }] as never);
    }
  });
}
