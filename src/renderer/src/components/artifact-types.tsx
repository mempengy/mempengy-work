/**
 * What each kind of artifact looks like in the window: its icon and what it is called. A table typed by kind, so a new kind in
 * `ARTIFACT_KINDS` fails the build here until it says how it appears in links, chips, search and the artifacts list.
 */
import { FileText, LayoutGrid, Monitor, Workflow } from 'lucide-preact';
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

export const artifactTypes: Record<ArtifactKind, ArtifactTypeWindow> = {
  doc: { Icon: () => FileText, noun: () => copy.editor.kind.document, listNoun: () => copy.editor.kind.document },
  flow: {
    Icon: (format) => featureArtifactType('flow')?.icon(format) ?? Workflow,
    noun: (format) => featureArtifactType('flow')?.noun(format) ?? copy.editor.kind.flow,
    listNoun: (format) => featureArtifactType('flow')?.noun(format) ?? copy.editor.kind.flow
  },
  a2ui: {
    Icon: (format) => featureArtifactType('a2ui')?.icon(format) ?? LayoutGrid,
    noun: (format) => featureArtifactType('a2ui')?.noun(format) ?? copy.editor.kind.visual,
    listNoun: (format) => featureArtifactType('a2ui')?.listNoun?.(format) ?? copy.editor.kind.visualArtifact
  },
  html: {
    Icon: (format) => featureArtifactType('html')?.icon(format) ?? Monitor,
    noun: (format) => featureArtifactType('html')?.noun(format) ?? copy.editor.kind.canvas,
    listNoun: (format) => featureArtifactType('html')?.noun(format) ?? copy.editor.kind.canvas
  },
  // Excel and PowerPoint files come from a feature; the plain look is the document's until it has loaded.
  office: {
    Icon: (format) => featureArtifactType('office')?.icon(format) ?? FileText,
    noun: (format) => featureArtifactType('office')?.noun(format) ?? copy.editor.kind.document,
    listNoun: (format) => featureArtifactType('office')?.noun(format) ?? copy.editor.kind.document
  }
};

/** The look of a kind. A kind this version does not know (from newer saved data) looks like a document. */
export const artifactTypeOf = (kind: ArtifactKind | string): ArtifactTypeWindow => artifactTypes[isArtifactKind(kind) ? kind : 'doc'];

export function ArtifactIcon({ kind, format, size = 13 }: { kind: ArtifactKind; format?: OfficeFormat; size?: number }) {
  const Icon = artifactTypeOf(kind).Icon(format);

  return <Icon size={size} />;
}
