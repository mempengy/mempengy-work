// The columns of an artifact row and how they are read.
import type { Selectable } from 'kysely';
import type { Artifact, ArtifactKind, Authorship, FileFormat } from '@mempengy/shared/ipc';
import { isArtifactKind } from '@mempengy/shared/artifact-kinds';
import { toActor } from '@mempengy/shared/actor';
import type { ArtifactsTable } from '../../domains';

export const KEEP_VERSIONS = 50;
/** Office files are whole copies, not text, so fewer are kept. */
export const KEEP_FILE_VERSIONS = 15;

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
  'blob_key',
  'actor',
  'created_at',
  'author',
  'author_name',
  'editor',
  'editor_name'
] as const;
