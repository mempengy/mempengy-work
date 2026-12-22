/** Between a document's Markdown and the editor's blocks. */
import { a2uiLinkMarker, parseA2UILink } from '../../../../shared/a2ui';
import { diffBlocks } from '../../../../shared/block-merge';
import { CHIP, chipMarker, chipsToMarkers, mapContent, markersToChips } from '../../../../shared/doc-chips';
import { flowLinkMarker, parseFlowLink } from '../../../../shared/flow';
import { htmlLinkMarker, parseHtmlLink } from '../../../../shared/html';
import { escapeMarkerPipes } from '../../../../shared/inline-artifact-links';

const sig = (block: any): string => JSON.stringify([block.type, block.props, block.content, (block.children ?? []).map(sig)]);

/** A block that just changed, and how much of its text was already there (that part is not faded again). */
export interface Changed {
  id: string;
  from: number;
  plain: boolean; // flowing text we can fade word by word; tables, code and the like are not
}

const partText = (part: any): string => {
  if (typeof part.text === 'string') {
    return part.text;
  }

  if (part.type === CHIP) {
    return chipMarker(part);
  }

  return part.content ? (textOf({ content: part.content }) ?? '') : '';
};

const textOf = (block: any): string | null => (Array.isArray(block?.content) ? block.content.map(partText).join('') : null);

/** Convert markdown-parsed blocks so ```mermaid, [[flow:...]], [[a2ui:...]], and [[html:...]] render as custom blocks. */
export function blocksIn(blocks: any[]): any[] {
  return blocks.map((block) => {
    const children = Array.isArray(block.children) && block.children.length ? blocksIn(block.children) : block.children;
    if (block.type === 'codeBlock') {
      const lang = String(block.props?.language ?? '').toLowerCase();
      if (lang === 'mermaid') {
        return { type: 'mermaid', props: { code: textOf(block) ?? '' }, children };
      }
    }

    if (block.type === 'paragraph') {
      const txt = textOf(block) ?? '';
      const flowLink = parseFlowLink(txt);
      if (flowLink) {
        return { type: 'flowLink', props: { flowId: String(flowLink.id), title: flowLink.title }, children };
      }

      const a2uiLink = parseA2UILink(txt);
      if (a2uiLink) {
        return { type: 'a2uiLink', props: { a2uiId: String(a2uiLink.id), title: a2uiLink.title }, children };
      }

      const htmlLink = parseHtmlLink(txt);
      if (htmlLink) {
        return { type: 'htmlLink', props: { htmlId: String(htmlLink.id), title: htmlLink.title }, children };
      }
    }

    const content = block.type === 'codeBlock' ? block.content : mapContent(block.content, markersToChips);

    return { ...block, content, children };
  });
}

/** Convert custom blocks back to standard blocks so blocksToMarkdownLossy preserves them losslessly. */
export function blocksOut(blocks: any[]): any[] {
  return blocks.map((block) => {
    const children = Array.isArray(block.children) && block.children.length ? blocksOut(block.children) : block.children;
    if (block.type === 'mermaid') {
      return { type: 'codeBlock', props: { language: 'mermaid' }, content: [{ type: 'text', text: String(block.props?.code ?? ''), styles: {} }], children };
    }

    if (block.type === 'flowLink') {
      const id = Number(block.props?.flowId);
      const text = id > 0 ? flowLinkMarker(id, block.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    if (block.type === 'a2uiLink') {
      const id = Number(block.props?.a2uiId);
      const text = id > 0 ? a2uiLinkMarker(id, block.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    if (block.type === 'htmlLink') {
      const id = Number(block.props?.htmlId);
      const text = id > 0 ? htmlLinkMarker(id, block.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    return { ...block, content: mapContent(block.content, chipsToMarkers), children };
  });
}

const readMarkdown = async (editor: { tryParseMarkdownToBlocks(md: string): unknown }, md: string) =>
  blocksIn((await editor.tryParseMarkdownToBlocks(escapeMarkerPipes(md))) as Parameters<typeof blocksIn>[0]);

export const toMarkdown = (editor: any): Promise<string> => editor.blocksToMarkdownLossy(blocksOut(editor.document));

const emptyLine = (block: { type: string; children?: unknown[] }) => block.type === 'paragraph' && !textOf(block) && !block.children?.length;

/**
 * Bring the editor to new markdown by replacing only the blocks that changed, so the cursor, selection and
 * scroll stay where they are while the agent writes. Returns the blocks that changed, or null when `stale` says
 * the editor moved on while the markdown was being read (a newer version arrived, or the user typed).
 */
export async function applyMarkdown(editor: any, md: string, stale: () => Promise<boolean>): Promise<Changed[] | null> {
  const next = await readMarkdown(editor, md);
  if (await stale()) {
    return null;
  }

  const cur: any[] = editor.document;
  // Markdown has no empty lines to keep, so the ones in the editor (where the user is about to type) are left alone.
  const hunks = diffBlocks(cur, next, (before, after) => sig(before) === sig(after)).filter(
    (hunk) => hunk.insert.length || !cur.slice(hunk.from, hunk.to).every(emptyLine)
  );
  const changed: Changed[] = [];
  // Last first, so the positions of the earlier runs still hold.
  for (const hunk of hunks.reverse()) {
    const old = cur.slice(hunk.from, hunk.to);
    let added: { id: string }[] = [];
    if (old.length && hunk.insert.length) {
      added = editor.replaceBlocks(old, hunk.insert).insertedBlocks;
    } else if (hunk.insert.length) {
      added = editor.insertBlocks(hunk.insert, cur[hunk.from - 1] ?? cur[0], hunk.from ? 'after' : 'before');
    } else {
      editor.removeBlocks(old);
    }

    changed.unshift(
      ...added.map((blk, i): Changed => {
        const now = textOf(hunk.insert[i]);
        const was = textOf(old[i]);

        return { id: blk.id, plain: now !== null, from: now !== null && was && now.startsWith(was) && hunk.insert[i].type === old[i].type ? was.length : 0 };
      })
    );
  }

  return changed;
}
