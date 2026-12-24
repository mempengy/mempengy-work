import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';
import { api } from '@/api';
import type { CursorBlock } from '../../../../shared/cursor-block';
import { toMarkdown } from '../doc-editor/markdown';
import type { DocEditor } from './use-doc-content';

/** While the same block is typed in, the store hears of it this often, and once more when the typing stops. */
const REPORT_EVERY_MS = 1000;

type Block = DocEditor['document'][number];

const readsAs = (block: Block) =>
  JSON.stringify([block.type, block.props, block.content, block.children.map((child) => [child.type, child.props, child.content])]);

/** The top-level block the cursor is in. */
async function bodyBlock(editor: DocEditor): Promise<CursorBlock | null> {
  let block: Block = editor.getTextCursorPosition().block;
  for (let parent = editor.getParentBlock(block); parent; parent = editor.getParentBlock(block)) {
    block = parent;
  }

  const same = editor.document.filter((other) => readsAs(other) === readsAs(block));
  const text = await toMarkdown({ document: [block], blocksToMarkdownLossy: (blocks: never) => editor.blocksToMarkdownLossy(blocks) });

  return text.trim() ? { key: block.id, text: text.trim(), nth: same.findIndex((other) => other.id === block.id) } : null;
}

/** Where the cursor is: in the title, in a block of the body, or nowhere in the document. */
async function cursorIn(wrap: HTMLElement, editor: DocEditor): Promise<CursorBlock | null> {
  const focused = document.activeElement;
  if (document.hidden || !focused || !wrap.contains(focused)) {
    return null;
  }

  if (focused.matches('[data-doc-title]')) {
    const title = focused.textContent?.trim();

    return title ? { key: 'title', text: `# ${title}`, nth: 0 } : null;
  }

  return focused.closest('.pengy-editor [contenteditable="true"]') ? bodyBlock(editor) : null;
}

type Options = { editor: DocEditor; wrap: RefObject<HTMLDivElement | null>; id: string | null; docId: number; isOff: boolean };

/** Tells the store which block the user is typing in, so that no agent writes over it. */
export function useCursorHold({ editor, wrap, id, docId, isOff }: Options) {
  useEffect(() => {
    const element = wrap.current;
    if (!element || !id || isOff) {
      return;
    }

    let sent = '';
    let timer: number | undefined;
    let isOver = false;
    const send = (cursor: CursorBlock | null) => {
      // Only a change is sent: a cursor left where it is lets the hold run out.
      const next = JSON.stringify(cursor);
      if (next !== (sent || 'null')) {
        sent = next;
        void api.artifacts.holdCursor(id, docId, cursor);
      }
    };

    const report = async () => {
      timer = undefined;
      const cursor = await cursorIn(element, editor);
      if (!isOver) {
        send(cursor);
      }
    };

    const schedule = () => {
      const isSameBlock = sent.includes(`"key":${JSON.stringify(editor.getTextCursorPosition().block.id)}`);
      if (!isSameBlock) {
        clearTimeout(timer);
        timer = window.setTimeout(() => void report(), 0);
      } else {
        timer ??= window.setTimeout(() => void report(), REPORT_EVERY_MS);
      }
    };

    document.addEventListener('selectionchange', schedule);
    document.addEventListener('visibilitychange', schedule);
    element.addEventListener('input', schedule);
    element.addEventListener('focusin', schedule);
    element.addEventListener('focusout', schedule);

    return () => {
      isOver = true;
      clearTimeout(timer);
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('visibilitychange', schedule);
      element.removeEventListener('input', schedule);
      element.removeEventListener('focusin', schedule);
      element.removeEventListener('focusout', schedule);
      send(null);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the editor and the element are the same for the life of the page
  }, [id, docId, isOff]);
}
