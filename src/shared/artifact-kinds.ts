/**
 * The kinds of artifact. The list is the one place that says which kinds exist; what each kind does lives in the registries that are
 * typed `Record<ArtifactKind, …>` (main: `src/main/artifact-types.ts`; window: `src/renderer/src/components/artifact-types.tsx`), so
 * adding a kind here makes the compiler list every place that has to learn about it.
 */
export const ARTIFACT_KINDS = ['doc', 'flow', 'a2ui', 'html', 'office'] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** The kinds a link to which is drawn as a card when it stands on a line of its own; the others stay a chip in the line. */
export const hasLinkCard = (kind: ArtifactKind): boolean => kind !== 'doc' && kind !== 'office';

export const isArtifactKind = (value: unknown): value is ArtifactKind => ARTIFACT_KINDS.some((kind) => kind === value);
