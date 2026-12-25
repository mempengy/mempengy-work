import { featureCopy } from '../../src/feature-api/shared';

/** The words the web tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('web', {
  web_search: {
    done: 'Searched {x}',
    doing: 'Searching {x}',
    query: (text: string) => `the web for “${text}”`,
    unnamed: 'the web'
  },
  web_fetch: {
    done: 'Read {x}',
    doing: 'Reading {x}',
    unnamed: 'a web page'
  }
});
