import { ArtifactSession, type MainFeature } from '@mempengy/feature-api/main';
import { artifactHtmlTools } from './server/tools';
import { html } from '@mempengy/shared/features/html/shared';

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
