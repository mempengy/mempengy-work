/** The words the office tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = {
  office_create: { done: 'Created {x}', doing: 'Creating {x}', unnamed: 'a file' },
  office_outline: { done: 'Looked at the file', doing: 'Looking at the file' },
  office_read: { done: 'Read part of the file', doing: 'Reading part of the file' },
  office_find: { done: 'Searched the file', doing: 'Searching the file' },
  office_preview: { done: 'Looked at the file', doing: 'Looking at the file' },
  office_replace: { done: 'Replaced text in the file', doing: 'Replacing text in the file' },
  office_pptx_edit: { done: 'Edited the deck', doing: 'Editing the deck' },
  office_pptx_replace_slide: { done: 'Redid a slide', doing: 'Redoing a slide' },
  office_xlsx_write: { done: 'Wrote cells', doing: 'Writing cells' }
} as const;
