import type { ArtifactStore } from '../../artifacts';
import type { Actor } from '@mempengy/shared/actor';
import type { CommentData } from '../../data/types';
import { ArtifactSession, type ClaimAccess } from './artifact-session';
import { artifactDocTools } from './artifact-doc-tools';
import { artifactCollabTools } from './artifact-collab-tools';
import { artifactPublishTool, type ReadComputerFile } from './artifact-publish-tool';

export { authorArg } from './artifact-args';

/** Tools for the chat's artifacts: the documents (`doc`) and what the store keeps for any kind. The tools of each other kind (flow, a2ui, html, office) come from the feature that adds it. */
export function artifactTools(
  store: ArtifactStore,
  comments: CommentData,
  {
    resourceThreadId = (id) => id,
    actorOf = () => 'persona',
    claims,
    readComputerFile
  }: { resourceThreadId?: (threadId: string) => string; actorOf?: (threadId: string) => Actor; claims?: ClaimAccess; readComputerFile?: ReadComputerFile } = {}
) {
  const session = new ArtifactSession(store, comments, claims, { resourceThreadId, actorOf });

  return [...artifactDocTools(session), ...artifactCollabTools(session), ...(readComputerFile ? [artifactPublishTool(session, readComputerFile)] : [])];
}
