import type { MainFeature } from '../../src/main/contrib-host/types';
import { ArtifactSession } from '../../src/main/agent/tools/artifact-session';
import { artifactFlowTools } from './server/tools';
import { flow } from './shared';

/** Flow diagrams as a feature: the three tools that draw and change them. */
export const flowMain: MainFeature = {
  manifest: flow,
  setup(context) {
    const { artifacts, comments, actorOf, claims } = context.core!;

    return {
      tools: () =>
        artifactFlowTools(new ArtifactSession(artifacts, comments, claims(), { resourceThreadId: (threadId) => context.resourceIdOf(threadId), actorOf }))
    };
  }
};
