import { featureCopy } from '../../src/feature-api/shared';

/** The words the canvas tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('html', {
  html_create: {
    done: 'Created canvas “{x}”',
    doing: 'Creating canvas “{x}”'
  },
  html_update: {
    done: 'Updated the canvas',
    doing: 'Updating the canvas'
  }
});
