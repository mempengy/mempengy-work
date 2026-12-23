/**
 * The document's title: one line of plain words over the body. The keys that would cross a line in one text carry the cursor between
 * the two.
 */
import type { RefObject } from 'preact';
import { copy } from '../../../../themes/active';
import type { DocEditor } from './use-doc-content';

type Props = {
  editor: DocEditor;
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onInput: (value: string) => void;
};

const isEmptyLine = (block: DocEditor['document'][number]) => block.type === 'paragraph' && Array.isArray(block.content) && !block.content.length;

function focusBody(editor: DocEditor) {
  editor.setTextCursorPosition(editor.document[0], 'start');
  editor.focus();
}

/** Enter in the title: on to an empty line at the top of the body, making one if there is none. */
function startLine(editor: DocEditor) {
  if (!isEmptyLine(editor.document[0])) {
    editor.insertBlocks([{ type: 'paragraph' }], editor.document[0], 'before');
  }

  focusBody(editor);
}

const UPWARD_KEYS = ['Backspace', 'ArrowUp', 'ArrowLeft'];

/** One of the upward keys on its own, outside a half-typed character. */
const isUpwardKey = (e: KeyboardEvent) => UPWARD_KEYS.includes(e.key) && !e.isComposing && !(e.shiftKey || e.metaKey || e.ctrlKey || e.altKey);

/** The cursor, with nothing selected, before the first character of the body. */
function isAtBodyStart(editor: DocEditor) {
  if (!editor.isFocused()) {
    return false;
  }

  const { empty, $from } = editor.prosemirrorState.selection;

  return empty && $from.parentOffset === 0 && editor.getTextCursorPosition().block.id === editor.document[0].id;
}

/** Backspace, Up and Left at the very start of the body go to the end of the title. */
export function leaveBodyUpwards(editor: DocEditor, field: HTMLTextAreaElement | null, e: KeyboardEvent) {
  if (!field || !isUpwardKey(e) || !isAtBodyStart(editor)) {
    return;
  }

  const { block } = editor.getTextCursorPosition();
  // Backspace first turns a heading or a list item back into text, as it does anywhere else.
  if (e.key === 'Backspace' && block.type !== 'paragraph') {
    return;
  }

  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Backspace' && isEmptyLine(block) && editor.document.length > 1) {
    editor.removeBlocks([block]);
  }

  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

export function DocTitle({ editor, field, value, onInput }: Props) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) {
      return;
    }

    const input = e.currentTarget as HTMLTextAreaElement;
    const isAtEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    if (e.key === 'Enter') {
      e.preventDefault();
      startLine(editor);
    } else if (isAtEnd && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowRight')) {
      e.preventDefault();
      focusBody(editor);
    }
  };

  return (
    <textarea
      ref={field}
      rows={1}
      value={value}
      placeholder={copy.editor.doc.addTitle}
      aria-label={copy.editor.doc.title}
      class="block w-full resize-none select-text overflow-hidden bg-transparent px-[clamp(28px,6cqw,52px)] text-[24px] font-semibold leading-[1.3] tracking-[-0.01em] outline-none [field-sizing:content] placeholder:text-muted-foreground/40"
      onInput={(e) => onInput((e.target as HTMLTextAreaElement).value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={onKeyDown}
    />
  );
}
