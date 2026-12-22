/** Between a document's Markdown and the editor's blocks. */
import { a2uiLinkMarker, parseA2UILink } from '../../../../shared/a2ui';
import { diffBlocks } from '../../../../shared/block-merge';
import { CHIP, chipMarker, chipsToMarkers, mapContent, markersToChips } from '../../../../shared/doc-chips';
import { flowLinkMarker, parseFlowLink } from '../../../../shared/flow';
import { htmlLinkMarker, parseHtmlLink } from '../../../../shared/html';
import { escapeMarkerPipes } from '../../../../shared/inline-artifact-links';

const sig = (b: any): string => JSON.stringify([b.type, b.props, b.content, (b.children ?? []).map(sig)]);

/** A block that just changed, and how much of its text was already there (that part is not faded again). */
export interface Changed {
  id: string;
  from: number;
  plain: boolean; // flowing text we can fade word by word; tables, code and the like are not
}

const textOf = (b: any): string | null =>
  Array.isArray(b?.content)
    ? b.content
        .map((c: any) => (typeof c.text === 'string' ? c.text : c.type === CHIP ? chipMarker(c) : c.content ? textOf({ content: c.content }) : ''))
        .join('')
    : null;

/** Convert markdown-parsed blocks so ```mermaid, [[flow:...]], [[a2ui:...]], and [[html:...]] render as custom blocks. */
export function blocksIn(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksIn(b.children) : b.children;
    if (b.type === 'codeBlock') {
      const lang = String(b.props?.language ?? '').toLowerCase();
      if (lang === 'mermaid') {
        return { type: 'mermaid', props: { code: textOf(b) ?? '' }, children };
      }
    }

    if (b.type === 'paragraph') {
      const txt = textOf(b) ?? '';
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

    const content = b.type === 'codeBlock' ? b.content : mapContent(b.content, markersToChips);

    return { ...b, content, children };
  });
}

/** Convert custom blocks back to standard blocks so blocksToMarkdownLossy preserves them losslessly. */
export function blocksOut(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksOut(b.children) : b.children;
    if (b.type === 'mermaid') {
      return { type: 'codeBlock', props: { language: 'mermaid' }, content: [{ type: 'text', text: String(b.props?.code ?? ''), styles: {} }], children };
    }

    if (b.type === 'flowLink') {
      const id = Number(b.props?.flowId);
      const text = id > 0 ? flowLinkMarker(id, b.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    if (b.type === 'a2uiLink') {
      const id = Number(b.props?.a2uiId);
      const text = id > 0 ? a2uiLinkMarker(id, b.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    if (b.type === 'htmlLink') {
      const id = Number(b.props?.htmlId);
      const text = id > 0 ? htmlLinkMarker(id, b.props?.title) : '';

      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children };
    }

    return { ...b, content: mapContent(b.content, chipsToMarkers), children };
  });
}

const readMarkdown = async (editor: { tryParseMarkdownToBlocks(md: string): unknown }, md: string) =>
  blocksIn((await editor.tryParseMarkdownToBlocks(escapeMarkerPipes(md))) as Parameters<typeof blocksIn>[0]);

export const toMarkdown = (editor: any): Promise<string> => editor.blocksToMarkdownLossy(blocksOut(editor.document));

const emptyLine = (b: { type: string; children?: unknown[] }) => b.type === 'paragraph' && !textOf(b) && !b.children?.length;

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
  const hunks = diffBlocks(cur, next, (x, y) => sig(x) === sig(y)).filter((h) => h.insert.length || !cur.slice(h.from, h.to).every(emptyLine));
  const changed: Changed[] = [];
  // Last first, so the positions of the earlier runs still hold.
  for (const h of hunks.reverse()) {
    const old = cur.slice(h.from, h.to);
    let added: { id: string }[] = [];
    if (old.length && h.insert.length) {
      added = editor.replaceBlocks(old, h.insert).insertedBlocks;
    } else if (h.insert.length) {
      added = editor.insertBlocks(h.insert, cur[h.from - 1] ?? cur[0], h.from ? 'after' : 'before');
    } else {
      editor.removeBlocks(old);
    }

    changed.unshift(
      ...added.map((blk, i): Changed => {
        const now = textOf(h.insert[i]);
        const was = textOf(old[i]);

        return { id: blk.id, plain: now !== null, from: now !== null && was && now.startsWith(was) && h.insert[i].type === old[i].type ? was.length : 0 };
      })
    );
  }

  return changed;
}
