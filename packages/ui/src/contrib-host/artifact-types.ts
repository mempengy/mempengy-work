/**
 * The kinds of artifact that features own, filled in when the window starts (`startFeatures`). A module of its own with no imports from
 * `contrib/`, so the code that draws links and tabs can ask it without being drawn into the features' import cycles.
 */
import type { ArtifactKind } from '@mempengy/shared/artifact-kinds';
import type { FeatureArtifactType } from './types';

const types: Partial<Record<ArtifactKind, FeatureArtifactType>> = {};

export const setFeatureArtifactTypes = (given: Partial<Record<ArtifactKind, FeatureArtifactType>>) => void Object.assign(types, given);

/** The "new" menu's entries that features add, in the order the features are listed. */
export const featureNewEntries = () => Object.values(types).flatMap((type) => type?.newEntries ?? []);

export const featureArtifactType = (kind: ArtifactKind): FeatureArtifactType | undefined => types[kind];
