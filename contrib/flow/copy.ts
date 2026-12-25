import { featureCopy } from '../../src/feature-api/shared';

/** The words the flow tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('flow', {
  flow_create: {
    done: 'Drew flow “{x}”',
    doing: 'Drawing flow “{x}”'
  },
  flow_update: {
    done: 'Updated the flow',
    doing: 'Updating the flow'
  },
  flow_patch: {
    done: 'Edited a flow',
    doing: 'Editing a flow'
  }
});
