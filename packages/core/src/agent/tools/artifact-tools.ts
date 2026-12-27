import type { ArtifactStore } from '../../artifacts';
import type { Actor } from '@mempengy/shared/actor';
import type { CommentStore } from '../../comments';
import { ArtifactSession, type ClaimAccess } from './artifact-session';
import { artifactDocTools } from './artifact-doc-tools';
import { artifactCollabTools } from './artifact-collab-tools';

export { authorArg } from './artifact-args';

/** Tools for the chat's artifacts: the documents (`doc`) and what the store keeps for any kind. The tools of each other kind (flow, a2ui, html, office) come from the feature that adds it. */
export function artifactTools(
  store: ArtifactStore,
  comments: CommentStore,
  {
    resourceThreadId = (id) => id,
    actorOf = () => 'persona',
    claims
  }: { resourceThreadId?: (threadId: string) => string; actorOf?: (threadId: string) => Actor; claims?: ClaimAccess } = {}
) {
  const session = new ArtifactSession(store, comments, claims, { resourceThreadId, actorOf });

  return [...artifactDocTools(session), ...artifactCollabTools(session)];
}
