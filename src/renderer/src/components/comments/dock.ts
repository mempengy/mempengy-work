/** The width of the comments column beside a document: `w-80` in the panel, `pr-80` on the page. */
export const COMMENTS_COLUMN_W = 320;

/**
 * The pane width from which the persistent columns beside a document show: the list of headings and the comments.
 * Equal to the two reserved 320px side margins (`px-80`) plus the document container's 640px minimum max-width (320 + 640 + 320).
 */
const SIDE_COLUMNS_FROM = 1280;

export const fitsSideColumns = (paneWidth: number) => paneWidth >= SIDE_COLUMNS_FROM;
