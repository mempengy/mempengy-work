import { ArtifactSession, type MainFeature } from '@mempengy/feature-api/main';
import { artifactA2uiTools } from './server/tools';
import { a2ui } from '@mempengy/shared/features/a2ui/shared';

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
