import type { BlockWrite } from '../block-write';
import type { CursorBlock } from '../cursor-block';
import type { ThreadMode } from '../events';
import type { QuoteAnchor } from '../quote-anchor';
import type { SlideSpotPick } from '../slide-pin';
import type { Artifact, ArtifactHit, ArtifactSummary, ArtifactVersion, Comment, NewArtifact, OfficeFormat } from './artifacts';

/** Documents and the other artifacts, their comments, and office files. */
export interface ArtifactIpc {
  'artifacts:list': (threadId: string) => ArtifactSummary[];
  'artifacts:get': (threadId: string, docId?: number) => Artifact | null;
  /** The user's "new" in the pane: an empty document or Office file, named so it never replaces one that exists. The agent sees it like any other. */
  'artifacts:new': (threadId: string, what: NewArtifact) => ArtifactSummary;
  /** An empty file of that kind (a deck has one blank slide), for starting over in the editor. */
  'office:blank': (format: OfficeFormat) => Promise<Uint8Array>;
  'artifacts:rename': (threadId: string, docId: number, title: string) => ArtifactSummary;
  'artifacts:holdCursor': (threadId: string, docId: number, cursor: CursorBlock | null) => void;
  'artifacts:delete': (threadId: string, docId: number) => void;
  /** The user's edit. With `base` (the editor's text when last in step) it is merged into the stored document, or, for the kinds that cannot be merged, saved only if nothing changed since. Returns what is stored. */
  'artifacts:save': (threadId: string, docId: number, markdown: string, base?: string) => Artifact | null;
  /** The user's edit as operations on blocks, by the IDs the editor and the store share. Never refused. Returns what is stored. */
  'artifacts:saveBlocks': (threadId: string, docId: number, operations: BlockWrite[]) => Artifact | null;
  /** The file of an `office` artifact, or of one of its versions; null for other kinds or an unknown id. */
  'artifacts:getBytes': (threadId: string, docId: number, versionId?: number) => Uint8Array | null;
  /** A document as a Word file, made from its text; null for any other kind or an unknown id. */
  'artifacts:exportDocx': (threadId: string, docId: number) => Promise<Uint8Array | null>;
  /** A document as a PDF, printed from its text; null for any other kind or an unknown id. */
  'artifacts:exportPdf': (threadId: string, docId: number) => Promise<Uint8Array | null>;
  /** The user's edit of an `office` artifact: the saved file. The main process makes the text rendering from it. */
  'artifacts:saveBytes': (threadId: string, docId: number, bytes: Uint8Array, byUser?: boolean) => Promise<void>;
  'artifacts:versions': (threadId: string, docId: number) => ArtifactVersion[];
  'artifacts:restore': (threadId: string, docId: number, versionId: number) => Artifact | null;
  'comments:list': (threadId: string, docId: number) => Comment[];
  'comments:add': (threadId: string, docId: number, passage: { quote: string; anchor?: QuoteAnchor; spot?: SlideSpotPick }, body: string) => Comment;
  /** Moves a slide comment's pin to another place, or to the whole slide. */
  'comments:pin': (threadId: string, id: number, spot: SlideSpotPick) => void;
  'comments:anchor': (threadId: string, id: number, anchor: QuoteAnchor, quote: string) => void;
  'comments:reply': (threadId: string, parentId: number, body: string) => Comment;
  'comments:resolve': (threadId: string, id: number, resolved: boolean) => void;
  'comments:delete': (threadId: string, id: number) => void;
  /** Asks the chat's agent about a thread again. */
  'comments:ask': (threadId: string, id: number) => void;
  /** Artifacts of any chat of the mode, by title and text. */
  'artifacts:search': (query: string, mode: ThreadMode) => ArtifactHit[];
}
