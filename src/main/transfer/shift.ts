/** How the app's own rows moved when an import came in: this app may already have documents and comments, so the imported ones took later numbers. */
export interface ImportShift {
  /** A document's number here, from its number in the file. */
  artifact: (id: number) => number;
  /** A comment's number here, from its number in the file. */
  comment: (id: number) => number;
  /** Text with the links to documents that it holds, moved the same way. */
  links: (text: string) => string;
}
