import type { Selectable } from 'kysely';
import type { ArtifactsTable } from './domains';
import type { Artifact, ArtifactKind, Authorship, FileFormat } from '@mempengy/shared/ipc';
import { isArtifactKind } from '@mempengy/shared/artifact-kinds';
import { toActor, type Actor } from '@mempengy/shared/actor';
import { splitTitle } from '@mempengy/shared/doc-title';
import { copy } from '@mempengy/themes/active';
import type { LostComment } from './comment-follow';
import type { Identified } from '@mempengy/shared/block-ids';

/** The columns of an artifact row and how they are read. */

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

export const KEEP_VERSIONS = 50;
/** Office files are whole copies, not text, so fewer are kept. */
export const KEEP_FILE_VERSIONS = 15;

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

/** The kind a stored row names; a value no kind goes by is read as a document. */
export const toKind = (kind: unknown): ArtifactKind => (isArtifactKind(kind) ? kind : 'doc');
export const toFormat = (format: unknown): FileFormat | undefined => (typeof format === 'string' && format ? format : undefined);

type AuthorColumns = Pick<Selectable<ArtifactsTable>, 'actor' | 'created_at' | 'author' | 'author_name' | 'editor' | 'editor_name'>;

export const authorship = (row: AuthorColumns): Authorship => ({
  createdAt: row.created_at,
  author: row.author ? toActor(row.author) : null,
  editor: toActor(row.editor ?? row.actor),
  ...(row.author_name ? { authorName: row.author_name } : {}),
  ...(row.editor_name ? { editorName: row.editor_name } : {})
});

export const toArtifact = (
  row: Pick<Selectable<ArtifactsTable>, 'id' | 'kind' | 'format' | 'title' | 'markdown' | 'version' | 'revision' | 'updated_at'> & AuthorColumns
): Artifact => {
  const kind = toKind(row.kind);

  return {
    id: row.id,
    kind,
    title: row.title,
    markdown: row.markdown,
    version: row.version,
    revision: row.revision,
    updatedAt: row.updated_at,
    actor: toActor(row.actor),
    ...authorship(row),
    ...(kind === 'file' ? { format: toFormat(row.format) } : {})
  };
};

export const META_COLUMNS = [
  'id',
  'thread_id',
  'kind',
  'format',
  'title',
  'markdown',
  'version',
  'revision',
  'updated_at',
  'user_edited',
  'actor',
  'created_at',
  'author',
  'author_name',
  'editor',
  'editor_name'
] as const;

export const toBytes = (bytes: Uint8Array | null | undefined): Uint8Array | null =>
  bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;

/** Refuses an Office file that is empty or too large to keep. */
export function checkBytes(bytes: Uint8Array) {
  if (!bytes.byteLength) {
    throw new Error(copy.system.files.empty);
  }

  if (bytes.byteLength > MAX_OFFICE_BYTES) {
    throw new Error(copy.system.files.tooLarge);
  }
}
