/**
 * The document's title: one line of plain words over the body. The keys that would cross a line in one text carry the cursor between
 * the two. It is an editable element, not a form field, so that its words can be selected, commented on and highlighted.
 */
import { useLayoutEffect, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { copy } from '@mempengy/themes/active';
import type { DocEditor } from './use-doc-content';

type Props = {
  editor: DocEditor;
  field: RefObject<HTMLDivElement | null>;
  value: string;
  onInput: (value: string) => void;
  isReadOnly: boolean;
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
const isUpwardKey = (e: ReactKeyboardEvent) => UPWARD_KEYS.includes(e.key) && !e.nativeEvent.isComposing && !(e.shiftKey || e.metaKey || e.ctrlKey || e.altKey);

/** The cursor, with nothing selected, before the first character of the body. */
function isAtBodyStart(editor: DocEditor) {
  if (!editor.isFocused()) {
    return false;
  }

  const { empty, $from } = editor.prosemirrorState.selection;

  return empty && $from.parentOffset === 0 && editor.getTextCursorPosition().block.id === editor.document[0].id;
}

function focusEnd(field: HTMLElement) {
  field.focus();
  const selection = window.getSelection();
  selection?.selectAllChildren(field);
  selection?.collapseToEnd();
}

/** The cursor, with nothing selected, after the last character of the title. */
function isCaretAtEnd(field: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.isCollapsed) {
    return false;
  }

  const rest = document.createRange();
  rest.selectNodeContents(field);
  rest.setStart(selection.anchorNode, selection.anchorOffset);

  return !rest.toString();
}

/** Backspace, Up and Left at the very start of the body go to the end of the title. */
export function leaveBodyUpwards(editor: DocEditor, field: HTMLDivElement | null, e: ReactKeyboardEvent) {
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

  focusEnd(field);
}

export function DocTitle({ editor, field, value, onInput, isReadOnly }: Props) {
  // The element holds the text while it is typed in: writing it again would move the cursor and lose the undo history.
  useLayoutEffect(() => {
    if (field.current && field.current.textContent !== value) {
      field.current.textContent = value;
    }
  }, [field, value]);

  const readInput = (element: HTMLDivElement) => {
    // innerText, unlike textContent, keeps the line breaks that dropped text brings as elements.
    const typed = element.innerText;
    // An emptied element can hold a lone line break, which is no text at all and must not become a space.
    const line = /^[\r\n]*$/.test(typed) ? '' : typed.replace(/[\r\n]+/g, ' ');
    // Emptied, the element can keep a line break of its own, which would hide the placeholder.
    if (element.childElementCount || line !== typed || !line) {
      element.textContent = line;
      if (line) {
        focusEnd(element);
      }
    }

    onInput(line);
  };

  // Pasted lines are joined before they go in, so the cursor stays where the text landed.
  const onPaste = (e: ReactClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData?.getData('text/plain') ?? '';
    document.execCommand('insertText', false, pasted.replace(/\s*[\r\n]+\s*/g, ' '));
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || isReadOnly) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      startLine(editor);
    } else if (!e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowRight') && isCaretAtEnd(e.currentTarget as HTMLElement)) {
      e.preventDefault();
      focusBody(editor);
    }
  };

  return (
    <div
      ref={field}
      contentEditable={isReadOnly ? 'false' : 'plaintext-only'}
      role="textbox"
      aria-readonly={isReadOnly}
      tabIndex={0}
      data-doc-title
      data-placeholder={copy.editor.doc.addTitle}
      aria-label={copy.editor.doc.title}
      className="relative min-h-[1.3em] select-text whitespace-pre-wrap break-words px-[clamp(16px,3cqw,28px)] text-[24px] font-semibold leading-[1.3] tracking-[-0.01em] outline-none empty:before:pointer-events-none empty:before:absolute empty:before:text-muted-foreground/40 empty:before:content-[attr(data-placeholder)]"
      onInput={(e) => readInput(e.currentTarget as HTMLDivElement)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  );
}
