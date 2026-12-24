/** The block of a document the user's cursor is in, as the editor knows it. */
export interface CursorBlock {
  /** The block's ID, which the editor and the store share; `title` for the title line. A block not saved yet has an ID the store does not know. */
  key: string;
}
