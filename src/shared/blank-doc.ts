/** Default body text shown in a newly created Markdown document until the user or agent replaces it. */
export const BLANK_DOC_BODY = 'Start writing here…';

/** Initial Markdown for a new document artifact: a heading matching the title and a placeholder body paragraph. */
export const blankDoc = (title: string) => `# ${title.trim() || 'Untitled document'}\n\n${BLANK_DOC_BODY}\n`;
