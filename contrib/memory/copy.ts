import { featureCopy } from '../../src/feature-api/shared';

/** The words of the memory tools: what a call says in the chat, and what the card asks before a note is saved. */
export const copy = featureCopy('memory', {
  memory_save: {
    done: 'Saved to memory',
    doing: 'Saving to memory'
  },
  memory_forget: {
    done: 'Forgot a note',
    doing: 'Forgetting a note'
  },
  approval: {
    title: 'Remember this for future chats?',
    hint: 'You can delete it any time in Settings.',
    approve: 'Remember',
    deny: "Don't remember"
  }
});
