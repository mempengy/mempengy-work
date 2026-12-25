import type { MainFeature } from '../../src/main/contrib-host/types';
import { ArtifactSession } from '../../src/main/agent/tools/artifact-session';
import { artifactFlowTools } from './server/tools';
import { flowPartRules } from './server/claim-rules';
import { flow } from './shared';

/** Flow diagrams as a feature: the three tools that draw and change them. */
export const flowMain: MainFeature = {
  manifest: flow,
  setup(context) {
    const { artifacts, comments, actorOf, claims } = context.core!;

    return {
      partRules: { flow: flowPartRules },
      tools: () =>
        artifactFlowTools(new ArtifactSession(artifacts, comments, claims(), { resourceThreadId: (threadId) => context.resourceIdOf(threadId), actorOf }))
    };
  }
};
