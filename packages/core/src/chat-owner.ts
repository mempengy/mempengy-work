import type { ThreadKind } from '@mempengy/shared/thread-kinds';

/** The kinds of chat that work in another chat's documents, folder and project: it is their parent. */
export const OWNED_KINDS: readonly ThreadKind[] = ['side', 'agent'];
