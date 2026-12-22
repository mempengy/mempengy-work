import type { ArtifactStore } from '../../artifacts';
import type { Actor } from '../../../shared/actor';
import type { CommentStore } from '../../comments';
import { ArtifactSession, type ClaimAccess } from './artifact-session';
import { artifactDocTools } from './artifact-doc-tools';
import { artifactCollabTools } from './artifact-collab-tools';
import { artifactFlowTools } from './artifact-flow-tools';
import { artifactVisualTools } from './artifact-visual-tools';

export { authorArg } from './artifact-args';

/** Tools for the chat's artifacts: markdown documents (`doc`), interactive React Flow graphs (`flow`), declarative A2UI surfaces (`a2ui`), and sandboxed HTML/CSS mockups (`html`). A chat can hold several. */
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

  return [...artifactDocTools(session), ...artifactFlowTools(session), ...artifactVisualTools(session), ...artifactCollabTools(session)];
}
