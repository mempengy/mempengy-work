/** The width of the comments column beside a document: `w-80` in the panel, `pr-80` on the page. */
export const COMMENTS_COLUMN_W = 320;

/**
 * The pane width from which the persistent columns beside a document show: the list of headings and the comments.
 * Equal to the left rail (`w-64`, 256px) + document minimum max-width (640px) + right comments column (`w-80`, 320px).
 */
const SIDE_COLUMNS_FROM = 1216;

export const fitsSideColumns = (paneWidth: number) => paneWidth >= SIDE_COLUMNS_FROM;
