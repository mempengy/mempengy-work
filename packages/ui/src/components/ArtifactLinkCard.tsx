import type { ArtifactKind } from '@mempengy/shared/artifact-kinds';
import { featureArtifactType } from '@/contrib-host/artifact-types';

/** The card a link to an artifact is drawn as: the feature's own that supplies the kind. */
export function ArtifactLinkCard({ kind, id, title, className }: { kind: ArtifactKind; id: number; title?: string; className?: string }) {
  const Card = featureArtifactType(kind)?.LinkCard;

  return Card ? <Card id={id} title={title} className={className} /> : null;
}
