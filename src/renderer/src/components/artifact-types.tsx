/**
 * What each kind of artifact looks like in the window: its icon and what it is called. A feature that adds a kind says so in its
 * `artifactTypes`; the document's look is the fallback.
 */
import { FileText } from 'lucide-preact';
import { isArtifactKind, type ArtifactKind } from '../../../shared/artifact-kinds';
import type { OfficeFormat } from '../../../shared/ipc';
import { copy } from '../../../themes/active';
import { featureArtifactType } from '@/contrib-host/artifact-types';

export interface ArtifactTypeWindow {
  Icon: (format?: OfficeFormat) => typeof FileText;
  /** What the artifact is called in a link or a chip. */
  noun: (format?: OfficeFormat) => string;
  /** What it is called in the list of a chat's artifacts. */
  listNoun: (format?: OfficeFormat) => string;
}

const DOC_LOOK: ArtifactTypeWindow = { Icon: () => FileText, noun: () => copy.editor.kind.document, listNoun: () => copy.editor.kind.document };

/**
 * The look of a kind: a feature's own when it supplies the kind, the document's for `doc` and for a kind this version does not
 * know (from newer saved data), and for a kind whose feature has not started.
 */
export const artifactTypeOf = (kind: ArtifactKind | string): ArtifactTypeWindow => {
  const type = isArtifactKind(kind) ? featureArtifactType(kind) : undefined;
  if (!type) {
    return DOC_LOOK;
  }

  return {
    Icon: (format) => type.icon(format),
    noun: (format) => type.noun(format),
    listNoun: (format) => (type.listNoun ?? type.noun)(format)
  };
};

export function ArtifactIcon({ kind, format, size = 13 }: { kind: ArtifactKind; format?: OfficeFormat; size?: number }) {
  const Icon = artifactTypeOf(kind).Icon(format);

  return <Icon size={size} />;
}
