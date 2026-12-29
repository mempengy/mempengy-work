import type { Actor } from '@mempengy/shared/actor';
import { splitTitle } from '@mempengy/shared/doc-title';
import { copy } from '@mempengy/themes/active';
import type { LostComment } from './comment-follow';
import type { Identified } from '@mempengy/shared/block-ids';

/** What a write of an artifact may say, and the rules of its name and its file. */

/**
 * Who a write is by, and (later) the text it was based on. Every agent write takes one; the default is the persona.
 * `author` is who a new artifact is by when that is not the one writing it. `reauthor` sets it on an existing artifact too,
 * for a create that fills an empty placeholder.
 */
export interface WriteOpts {
  actor?: Actor;
  baseVersion?: number;
  /** Block operations only: the revision the agent read. A block changed after it is refused. */
  baseRevision?: number;
  author?: Actor;
  reauthor?: boolean;
  /** Told the open comments whose words the write took away. */
  onLost?: (comments: LostComment[]) => void;
}

/** Who holds which part of an artifact, as the store asks about it. */
export interface ArtifactLocks {
  /** Throws when the change would touch a part another agent holds. A rename also takes the whole page. */
  assertFree: (change: {
    artifactId: number;
    actor: Actor;
    before: string;
    after: string;
    blocks: { before: Identified[]; after: Identified[] };
    isRename?: boolean;
  }) => Promise<void> | void;
  /** The blocks changed, whoever changed them: what is held moves with them. */
  follow: (threadId: string, artifactId: number) => Promise<void> | void;
}

/** The people an artifact can be by, as the app knows them. */
export interface People {
  /** The persona's or a huddle member's name; undefined when there is no such member. */
  nameOf: (actor: Actor) => string | undefined;
  /** The persona or a member of this chat, by name. */
  find: (threadId: string, name: string) => Actor | undefined;
  /** The names `find` accepts in this chat. */
  names: (threadId: string) => string[];
}

/** Same ceiling as opening a file from the workspace. */
export const MAX_OFFICE_BYTES = 30 * 1024 * 1024;

export const MIME_OF_FORMAT: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

/** A document is named by its title, the level one heading on its first line. A heading further down does not name it. */
export const headingOf = (markdown: string) => splitTitle(markdown).title.text || undefined;

/**
 * A document's name once the user has edited it: its title. When the user takes the title away it is untitled, while a name that
 * never came from a title stays.
 */
export function nameAfterEdit(before: { markdown: string; title: string }, markdown: string): string {
  const title = headingOf(markdown);
  if (title) {
    return title;
  }

  return splitTitle(before.markdown).title.text === before.title ? copy.system.artifacts.untitled : before.title;
}

/** Refuses an Office file that is empty or too large to keep. */
export function checkBytes(bytes: Uint8Array) {
  if (!bytes.byteLength) {
    throw new Error(copy.system.files.empty);
  }

  if (bytes.byteLength > MAX_OFFICE_BYTES) {
    throw new Error(copy.system.files.tooLarge);
  }
}

/** A plain view of the bytes: a store may hand back a Buffer. */
export const toBytes = (bytes: Uint8Array | null | undefined): Uint8Array | null =>
  bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
