import type { MainFeature } from '../../src/main/contrib-host/types';
import { ArtifactSession } from '../../src/main/agent/tools/artifact-session';
import { artifactA2uiTools } from './server/tools';
import { a2ui } from './shared';

/** Visual surfaces as a feature: the tools that show them in the reply and keep them as artifacts. */
export const a2uiMain: MainFeature = {
  manifest: a2ui,
  setup(context) {
    const { artifacts, comments, actorOf, claims } = context.core!;

    return {
      tools: () =>
        artifactA2uiTools(new ArtifactSession(artifacts, comments, claims(), { resourceThreadId: (threadId) => context.resourceIdOf(threadId), actorOf }))
    };
  }
};
