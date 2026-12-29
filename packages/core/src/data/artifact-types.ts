// Documents and files of chats, and attached files, as they pass between the loop and the data.
import type { Actor } from '@mempengy/shared/actor';
import type { ThreadMode } from '@mempengy/shared/events';
import type { LostComment } from '../comment-follow';
import type { StoredBlock } from '../doc-block-draft';
import type { Artifact, ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion } from '@mempengy/shared/ipc';

/** An artifact as it is kept. A document's text is what its blocks render to; an Office file's bytes are behind `bytes`. */
export interface StoredArtifact {
  artifact: Omit<Artifact, 'blocks'>;
  blocks: StoredBlock[];
  /** Changed by the user since the agent last wrote it. */
  isUserEdited: boolean;
  /** Names the file's content, when it has one: it is different whenever the content is. */
  fileKey: string | null;
}

/** Which state of an artifact a change was made from. Saving is refused when it is no longer in it. */
export interface ArtifactBase {
  version: number;
  revision: number;
  fileKey: string | null;
}

export interface NewFile {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

/** Who and when, as a write stamps them. */
export interface EditStamp {
  updatedAt: number;
  editor: Actor;
  editorName: string | null;
}

export interface NewArtifact extends EditStamp {
  title: string;
  kind: ArtifactKind;
  format?: string;
  /** The text. A document's is what its `blocks` render to. */
  markdown: string;
  blocks: StoredBlock[];
  file?: NewFile;
  actor: Actor;
  author: Actor;
  authorName: string | null;
}

/** What a save changes: a field left out stays as it is. */
export interface ArtifactChange {
  set: Partial<EditStamp> & {
    title?: string;
    /** Not for a document with `blocks`, whose text is what they render to. */
    markdown?: string;
    kind?: ArtifactKind;
    version?: number;
    revision?: number;
    actor?: Actor;
    author?: Actor;
    authorName?: string | null;
    isUserEdited?: boolean;
  };
  /** A document's blocks as they are to be; none for an artifact that stops being a document. */
  blocks?: StoredBlock[];
  file?: NewFile;
  /** Keep the artifact as it was as a version of it. */
  isSnapshot?: boolean;
}

export type SaveOutcome =
  | { isSaved: false }
  /** `lost` are the open comments whose words the change took away. */
  | { isSaved: true; artifact: StoredArtifact; lost: LostComment[] };

/**
 * The documents and files of chats, with their blocks and versions. Every method that takes an artifact also takes its chat and finds
 * it only there, so one chat never reaches another's.
 */
export interface ArtifactData {
  list(threadId: string): Promise<ArtifactSummary[]>;
  /** One artifact by id, or with no id the one touched most recently. */
  read(threadId: string, docId?: number): Promise<StoredArtifact | null>;
  create(threadId: string, artifact: NewArtifact): Promise<StoredArtifact>;
  /**
   * Saves a change if the artifact is still as `base` says, with its blocks, the version kept of it and the places of its comments in
   * one step. Refused when the caller's run lost the chat.
   */
  save(threadId: string, docId: number, base: ArtifactBase, change: ArtifactChange): Promise<SaveOutcome>;
  /** With its history and comments. */
  remove(threadId: string, docId: number): Promise<void>;
  versions(threadId: string, docId: number): Promise<ArtifactVersion[]>;
  version(
    threadId: string,
    docId: number,
    versionId: number
  ): Promise<{ title: string; markdown: string; hasFile: boolean; blocks: Pick<StoredBlock, 'id' | 'text' | 'tight'>[] } | null>;
  /** The text the artifact had at a version number, when that was kept. */
  textAt(threadId: string, docId: number, version: number): Promise<string | null>;
  /** The file of an Office artifact, or of one of its saved versions. */
  bytes(threadId: string, docId: number, versionId?: number): Promise<Uint8Array | null>;
  /** Artifacts of the mode's chats that match `query`, a match in the title ahead of one in the text. */
  search(query: string, mode: ThreadMode, limit: number): Promise<ArtifactHit[]>;
  /** Every written document of every chat of the caller's. */
  allDocuments(): Promise<{ id: number; title: string; markdown: string }[]>;
  /** Copies every artifact, with its history, to another chat. Returns old and new IDs. */
  copyThread(fromThreadId: string, toThreadId: string): Promise<[number, number][]>;
}

export interface StoredAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** Files attached to messages. They are large, so they are kept as blobs and count against the owner's storage. */
export interface AttachmentData {
  add(name: string, mime: string, bytes: Uint8Array): Promise<string>;
  meta(id: string): Promise<StoredAttachment | null>;
  bytes(id: string): Promise<Uint8Array | null>;
  remove(id: string): Promise<void>;
}
