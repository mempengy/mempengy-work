/** The width of the comments column beside a document: `w-80` in the panel, `pr-80` on the page. */
export const COMMENTS_COLUMN_W = 320;

/**
 * The pane width from which the columns beside a document show: the list of headings and the comments. It is one width for
 * both, so that the text is never pushed to one side. It leaves the text 560px between them.
 */
const SIDE_COLUMNS_FROM = 1088;

export const fitsSideColumns = (paneWidth: number) => paneWidth >= SIDE_COLUMNS_FROM;
