/** The block of a document the user's cursor is in, as the editor knows it. */
export interface CursorBlock {
  /** The editor's own name for it, which stays while its text is typed. */
  key: string;
  /** Its markdown. */
  text: string;
  /** Which of the blocks that read the same, counting from 0. */
  nth: number;
}
