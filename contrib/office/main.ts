import { implement, type MainFeature } from '../../src/main/contrib-host/types';
import { officeContract, office } from './shared';
import { OfficeLive } from './server/live';
import { officeEngine } from './server/engine';
import { officeTools } from './server/tools';

/** Excel and PowerPoint as a feature: the agent's tools, and the line to the editor that has a file open. */
export const officeMain: MainFeature = {
  manifest: office,
  setup(context) {
    const { artifacts, actorOf, claims } = context.core!;
    const live = new OfficeLive((request) => context.push(officeContract, 'live', request));

    return {
      fileEngine: officeEngine,
      tools: () => officeTools(artifacts, (threadId) => context.resourceIdOf(threadId), live, { actorOf, claims: claims() }),
      ipc: implement(officeContract, { reply: (rid, value) => live.reply(rid, value) })
    };
  }
};
