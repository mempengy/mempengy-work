import type { ComponentType } from 'preact';
import type { ArtifactKind } from '../../../shared/artifact-kinds';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { A2UILinkCard } from './A2UILinkCard';
import { HtmlLinkCard } from './HtmlLinkCard';

type Card = ComponentType<{ id: number; title?: string; className?: string }>;

/** The cards of the kinds the app draws itself. */
const APP_CARDS: Partial<Record<ArtifactKind, Card>> = {
  a2ui: ({ id, title, className }) => <A2UILinkCard a2uiId={id} title={title} className={className} />,
  html: ({ id, title, className }) => <HtmlLinkCard htmlId={id} title={title} className={className} />
};

/** The card a link to an artifact is drawn as: the feature's own when the kind comes from one, the app's for the rest. */
export function ArtifactLinkCard({ kind, id, title, className }: { kind: ArtifactKind; id: number; title?: string; className?: string }) {
  const Card = featureArtifactType(kind)?.LinkCard ?? APP_CARDS[kind];

  return Card ? <Card id={id} title={title} className={className} /> : null;
}
