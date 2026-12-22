export const copy = {
  title: 'Scratchpad',
  blurb: (name: string) => `A note for each chat that you and ${name} both edit.`,
  enable: 'Use the scratchpad',
  enableDetail: 'Adds a Scratchpad tab to the side pane and lets the agent read and rewrite it.',
  placeholder: 'Notes for this chat…',
  copyText: 'Copy note',
  noChat: 'Open a chat to use its scratchpad.',
  read: ['Read the scratchpad', 'Reading the scratchpad'],
  wrote: ['Updated the scratchpad', 'Updating the scratchpad']
} as const;
