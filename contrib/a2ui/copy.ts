/** The words a2ui's tools use in the chat: what the call says while it runs, and when it is done. */
export const copy = {
  a2ui_create: { done: 'Created visual “{x}”', doing: 'Creating visual “{x}”' },
  a2ui_update: { done: 'Updated the visual', doing: 'Updating the visual' },
  a2ui_show: { done: 'Showed a visual', doing: 'Preparing a visual' }
} as const;
