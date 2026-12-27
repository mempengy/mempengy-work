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
  },
  errors: {
    empty: 'Nothing to remember.',
    full: (max: string | number | null | undefined) => `Memory is full (${max} notes). Forget some first.`,
    noteLimit: (max: string | number | null | undefined) => `Keep a note under ${max} characters; split it into smaller facts.`
  },
  settings: {
    forget: 'Forget this',
    empty: 'Nothing remembered yet',
    forgetAll: 'Forget everything',
    confirmForget: 'Confirm: forget everything',
    emptyDetail: (name: string | number | null | undefined) =>
      `Tell ${name} something that should stick, like how you like answers written, and it can jot a note here. It asks first unless you've set it to auto-approve.`
  },
  settingsTab: {
    label: 'Memory',
    blurb: (name: string | number | null | undefined) => `What ${name} remembers about you. Delete anything you’d rather it forgot.`
  }
});
