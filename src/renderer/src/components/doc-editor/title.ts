/** A document's title is its first block, a level one heading. It is one line: it names the document. */
import type { DocEditor } from '../artifact-editor/use-doc-content';

/** The title block, when the document starts with one. */
function findTitle(editor: DocEditor) {
  const first = editor.document[0];

  return first?.type === 'heading' && first.props.level === 1 ? first : null;
}

/** Keeps Enter with a modifier, which would break the line, from doing so in the title. */
export function blockTitleBreak(editor: DocEditor, e: KeyboardEvent) {
  const isBreak = e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey);
  if (isBreak && editor.getTextCursorPosition().block.id === findTitle(editor)?.id) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** Puts a title that was pasted over several lines back on one. */
export function joinTitleLines(editor: DocEditor) {
  const title = findTitle(editor);
  if (!title || !JSON.stringify(title.content).includes('\\n')) {
    return;
  }

  const content = title.content.map((part) => (part.type === 'text' ? { ...part, text: part.text.replace(/\n+/g, ' ') } : part));
  editor.updateBlock(title, { content });
}
