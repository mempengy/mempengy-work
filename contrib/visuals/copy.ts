import { featureCopy } from '../../src/feature-api/shared';

/** The words the show tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('visuals', {
  show_image: {
    done: 'Showed a picture',
    doing: 'Showing a picture'
  },
  show_frame: {
    done: 'Showed {x}',
    doing: 'Showing {x}',
    unnamed: 'a page'
  }
});
