/** One replacement in an artifact's text. */
export interface TextEdit {
  oldText: string;
  newText: string;
}

function applyEdit(text: string, { oldText, newText }: TextEdit): string {
  if (!oldText) {
    throw new Error('old_text must not be empty.');
  }

  const occurrences = text.split(oldText).length - 1;
  if (occurrences === 0) {
    throw new Error('old_text was not found. Call artifact_read and copy the text exactly.');
  }

  if (occurrences > 1) {
    throw new Error(`old_text matches ${occurrences} places. Include more surrounding text so it is unique.`);
  }

  return text.replace(oldText, () => newText);
}

/** Applies the edits in order, each to the result of the one before. Throws a message that names the edit that failed. */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  return edits.reduce((current, edit, index) => {
    try {
      return applyEdit(current, edit);
    } catch (e) {
      if (edits.length === 1) {
        throw e;
      }

      const earlier = index ? ' An earlier edit in this call may have changed that text.' : '';
      throw new Error(`Edit ${index + 1} of ${edits.length} failed, so none were made: ${(e as Error).message}${earlier}`, { cause: e });
    }
  }, text);
}
