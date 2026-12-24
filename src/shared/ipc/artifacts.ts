import type { SlidePin } from '../slide-pin';
import type { QuoteAnchor } from '../quote-anchor';
import type { Actor } from '../actor';
import type { ArtifactKind } from '../artifact-kinds';

export type { ArtifactKind };

/** What the user can start from the pane: a Markdown document, or a Word, Excel or PowerPoint file. */
export type NewArtifact = 'doc' | OfficeFormat;

/** The file types an `office` artifact can hold. */
export type OfficeFormat = 'xlsx' | 'pptx';

/** Who an artifact is by and when it was made and last changed. The names are those saved for huddle members. */
export interface Authorship {
  createdAt: number | null;
  author: Actor | null;
  authorName?: string;
  editor: Actor;
  editorName?: string;
}

/** `markdown` is the document's text; for an `office` artifact it is a plain-text rendering of the file (the file itself comes from `artifacts:getBytes`). */
export interface Artifact extends Authorship {
  id: number;
  kind: ArtifactKind;
  title: string;
  markdown: string;
  version: number;
  /** Counts every change to the text, a user's save included, which `version` does not. */
  revision: number;
  updatedAt: number;
  /** A document's blocks in order, as the store holds them. The document's text is what they render to. Only a document has them. */
  blocks?: { id: string; text: string; tight: boolean }[];
  /** Who made the current text. */ actor: Actor;
  /** Set on `office` artifacts. */ format?: OfficeFormat;
}

export type ArtifactSummary = Pick<Artifact, 'id' | 'kind' | 'title' | 'version' | 'updatedAt' | 'format'> &
  Partial<Pick<Artifact, 'actor'> & Authorship> & { /** Sections still marked pending (outline-first writing). */ pending: number };

/** An artifact of any chat that matches a search. The snippet is there when its text matched, with the words in HIT_START / HIT_END. */
export interface ArtifactHit {
  threadId: string;
  id: number;
  kind: ArtifactKind;
  format?: OfficeFormat;
  title: string;
  snippet?: string;
}

export interface ArtifactVersion {
  id: number;
  version: number;
  title: string;
  at: number;
  /** Who made the text this version holds. */ actor: Actor;
}

export interface Comment {
  id: number;
  docId: number;
  parentId: number | null;
  quote: string;
  /** What surrounds the quote. Null when it was never seen in a document. */
  anchor: QuoteAnchor | null;
  /** Where on a presentation the comment points. Null elsewhere. */
  pin: SlidePin | null;
  body: string;
  author: Actor;
  resolved: boolean;
  createdAt: number;
}
