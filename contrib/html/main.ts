import type { MainFeature } from '../../src/main/contrib-host/types';
import { ArtifactSession } from '../../src/main/agent/tools/artifact-session';
import { artifactHtmlTools } from './server/tools';
import { html } from './shared';

/** HTML canvases as a feature: the tools that create and update them. */
export const htmlMain: MainFeature = {
  manifest: html,
  setup(context) {
    const { artifacts, comments, actorOf, claims } = context.core!;

    return {
      tools: () =>
        artifactHtmlTools(new ArtifactSession(artifacts, comments, claims(), { resourceThreadId: (threadId) => context.resourceIdOf(threadId), actorOf }))
    };
  }
};
