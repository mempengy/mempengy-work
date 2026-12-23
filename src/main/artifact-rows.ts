import { artifacts } from './schema';
import type { Artifact, ArtifactKind, Authorship, OfficeFormat } from '../shared/ipc';
import { toActor, type Actor } from '../shared/actor';
import { splitTitle, toPlainTitle } from '../shared/doc-title';
import { hasClash, mergeMarkdown } from '../shared/block-merge';
import { copy } from '../themes/active';

/** The columns of an artifact row and how they are read. */

/**
 * Who a write is by, and (later) the text it was based on. Every agent write takes one; the default is the persona.
 * `author` is who a new artifact is by when that is not the one writing it. `reauthor` sets it on an existing artifact too,
 * for a create that fills an empty placeholder.
 */
export interface WriteOpts {
  actor?: Actor;
  baseVersion?: number;
  author?: Actor;
  reauthor?: boolean;
  /** Sees the text before and after a rewrite, and throws to refuse it. */
  guard?: (before: string, after: string) => void;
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
export const KEEP_OFFICE_VERSIONS = 15;

/** Same ceiling as opening a file from the workspace. */
export const MAX_OFFICE_BYTES = 30 * 1024 * 1024;

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */

/** The name a document's first title heading gives it. A closing run of # counts as one only after a space, so "C#" keeps its own. */
export const headingOf = (md: string) => {
  const heading = md.match(/^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/m)?.[1];

  return (heading && toPlainTitle(heading)) || undefined;
};

/**
 * A document's name once the user has edited it: its title. When the user takes the title away it is untitled, while a name that
 * never came from a title stays.
 */
export function nameAfterEdit(before: { markdown: string; title: string }, markdown: string): string {
  const title = splitTitle(markdown).title.text;
  if (title) {
    return title;
  }

  return splitTitle(before.markdown).title.text === before.title ? copy.system.artifacts.untitled : before.title;
}

export const toKind = (kind: unknown): ArtifactKind => (kind === 'flow' || kind === 'a2ui' || kind === 'html' || kind === 'office' ? kind : 'doc');
export const toFormat = (format: unknown): OfficeFormat | undefined => (format === 'xlsx' || format === 'pptx' ? format : undefined);

/** `bytes` stays out of this: the file travels on its own so listing and reading never haul megabytes around. */
type AuthorColumns = Pick<typeof artifacts.$inferSelect, 'actor' | 'createdAt' | 'author' | 'authorName' | 'editor' | 'editorName'>;

export const authorship = (row: AuthorColumns): Authorship => ({
  createdAt: row.createdAt,
  author: row.author ? toActor(row.author) : null,
  editor: toActor(row.editor ?? row.actor),
  ...(row.authorName ? { authorName: row.authorName } : {}),
  ...(row.editorName ? { editorName: row.editorName } : {})
});

export const toArtifact = (
  row: Pick<typeof artifacts.$inferSelect, 'id' | 'kind' | 'format' | 'title' | 'markdown' | 'version' | 'updatedAt'> & AuthorColumns
): Artifact => {
  const kind = toKind(row.kind);

  return {
    id: row.id,
    kind,
    title: row.title,
    markdown: row.markdown,
    version: row.version,
    updatedAt: row.updatedAt,
    actor: toActor(row.actor),
    ...authorship(row),
    ...(kind === 'office' ? { format: toFormat(row.format) } : {})
  };
};

export const META = {
  id: artifacts.id,
  threadId: artifacts.threadId,
  kind: artifacts.kind,
  format: artifacts.format,
  title: artifacts.title,
  markdown: artifacts.markdown,
  version: artifacts.version,
  updatedAt: artifacts.updatedAt,
  userEdited: artifacts.userEdited,
  actor: artifacts.actor,
  createdAt: artifacts.createdAt,
  author: artifacts.author,
  authorName: artifacts.authorName,
  editor: artifacts.editor,
  editorName: artifacts.editorName
};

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

/**
 * An agent's text written from an older version, put together with what is stored now. Where both changed the same block neither may
 * silently win, so it is refused and the agent reads again.
 */
export function mergeStaleWrite(versions: { id: number; base: number; current: number }, baseText: string, incoming: string, stored: string) {
  if (hasClash(baseText, incoming, stored)) {
    throw new Error(
      `#${versions.id} changed in the same place since you read it (you read version ${versions.base}, it is now version ${versions.current}), so nothing was written. Call artifact_read and make your change again on the current text.`
    );
  }

  return mergeMarkdown(baseText, incoming, stored);
}
