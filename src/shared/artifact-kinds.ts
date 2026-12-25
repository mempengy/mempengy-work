import { manifests } from '../../contrib/shared';

/**
 * The kinds of artifact. The core knows two: `doc`, the written document, and `office`, a file with bytes and a format that the store
 * keeps beside the documents. Every other kind comes from a feature, which says so twice: in its manifest (`artifactKinds`, which is
 * what the running app reads) and by adding the name to `FeatureArtifactKinds` (which is what the compiler reads), so the registries
 * typed by kind stay exhaustive without the core ever naming a feature's kind.
 */
// oxlint-disable-next-line typescript/no-empty-object-type -- features add their kinds by declaration merging
export interface FeatureArtifactKinds {}

export type ArtifactKind = 'doc' | 'office' | keyof FeatureArtifactKinds;

const kinds = new Set<string>(['doc', 'office', ...manifests.flatMap((manifest) => manifest.artifactKinds ?? [])]);

/** Every kind this build knows, the features' included. */
export const artifactKinds = (): ArtifactKind[] => [...kinds] as ArtifactKind[];

/** The kinds a link to which is drawn as a card when it stands on a line of its own; the others stay a chip in the line. */
export const hasLinkCard = (kind: ArtifactKind): boolean => kind !== 'doc' && kind !== 'office';

export const isArtifactKind = (value: unknown): value is ArtifactKind => typeof value === 'string' && kinds.has(value);
