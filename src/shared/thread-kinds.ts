/** What a chat is: the core's own kinds, and those the features add (their manifests' `threadKinds`), with what each asks of the core. */
import { manifests } from '../../contrib/shared';
import type { ThreadKindTraits } from './contrib';

/** Chats the core makes itself: the user's own, side chats, and agents a feature runs for another chat. */
export type CoreThreadKind = 'chat' | 'side' | 'agent';
/** A core kind, or one a feature declares. */
export type ThreadKind = CoreThreadKind | (string & {});

let traits: Record<string, ThreadKindTraits> | undefined;
/** Read when asked, not when this file loads, so a feature that imports the core while the manifests are being listed does not meet them half made. */
const traitsOf = (): Record<string, ThreadKindTraits> =>
  (traits ??= Object.fromEntries(manifests.flatMap((manifest) => Object.entries(manifest.threadKinds ?? {}))));

/** The kinds that have the trait. */
export const kindsWith = (trait: keyof ThreadKindTraits): ThreadKind[] => Object.keys(traitsOf()).filter((kind) => traitsOf()[kind][trait]);

/** Whether a chat of this kind has the trait; false for a chat whose kind is not known yet. */
export const kindHas = (kind: ThreadKind | null | undefined, trait: keyof ThreadKindTraits): boolean => !!kind && !!traitsOf()[kind]?.[trait];
