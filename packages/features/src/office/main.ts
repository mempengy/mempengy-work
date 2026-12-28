import { implement, type FeatureRuntime, type MainFeature } from '@mempengy/feature-api/main';
import { officeContract, office } from '@mempengy/shared/features/office/shared';
import { OfficeLive } from './server/live';
import { officeEngines } from './server/engine';
import { officePartRules } from './server/claim-rules';
import { officeTools } from './server/tools';

/** Excel and PowerPoint as a feature: the agent's tools, and the line to the editor that has a file open. */
export const officeMain: MainFeature = {
  manifest: office,
  setup(context) {
    const { artifacts, actorOf, claims } = context.core!;
    const live = new OfficeLive((request) => context.push(officeContract, 'live', request));

    const runtime: FeatureRuntime & { isBusy(): boolean } = {
      // MERGE: `isBusy` is not in FeatureRuntime here yet.
      // Busy while an open editor is being asked for something.
      isBusy: () => live.isBusy(),
      onQuit: () => live.dispose(),
      fileEngines: officeEngines,
      partRules: { file: officePartRules },
      tools: () => officeTools(artifacts, (threadId) => context.resourceIdOf(threadId), live, { actorOf, claims: claims() }),
      ipc: implement(officeContract, { reply: (rid, value) => live.reply(rid, value) })
    };

    return runtime;
  }
};
