import type { ArtifactData, StoredArtifact } from './data/types';

/**
 * A write that says which version it was based on must not silently overwrite a newer one. A document is not written this way. Anything else is refused, so the agent reads the text again.
 */
export async function reconcileWrite(
  kept: Pick<ArtifactData, 'textAt'>,
  threadId: string,
  { artifact: current, isUserEdited }: StoredArtifact,
  { base, incoming }: { base: number; incoming: string }
): Promise<string> {
  if (base > current.version) {
    throw new Error(`Version ${base} of #${current.id} does not exist; it is at version ${current.version}. Call artifact_read.`);
  }

  if (base === current.version && !isUserEdited) {
    return incoming;
  }

  if (base === current.version && (await kept.textAt(threadId, current.id, base)) === null) {
    return incoming;
  }

  throw new Error(
    `#${current.id} changed since you read it (you read version ${base}, it is now version ${current.version}). Call artifact_read and make your change again on the current text.`
  );
}
