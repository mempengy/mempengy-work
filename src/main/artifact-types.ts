/**
 * What each kind of artifact brings to the main process. A table typed by kind: adding a kind to `ARTIFACT_KINDS` fails the build
 * here until the new kind says how it is linked in a message. Per-kind rules that belong to one subject (claims) live beside it.
 */
import type { ArtifactKind } from '../shared/artifact-kinds';
import { a2uiLinkMarker } from '../shared/a2ui';
import { docLinkMarker } from '../shared/doc-link';
import { flowLinkMarker } from '../shared/flow';
import { htmlLinkMarker } from '../shared/html';

export interface ArtifactTypeMain {
  /** The text that makes a link to an artifact of this kind, which the window draws as a chip. */
  linkMarker: (id: number, title: string) => string;
}

export const artifactTypes: Record<ArtifactKind, ArtifactTypeMain> = {
  doc: { linkMarker: docLinkMarker },
  flow: { linkMarker: flowLinkMarker },
  a2ui: { linkMarker: a2uiLinkMarker },
  html: { linkMarker: htmlLinkMarker },
  // A Word, Excel or PowerPoint file opens from the same kind of link as a document.
  office: { linkMarker: docLinkMarker }
};
