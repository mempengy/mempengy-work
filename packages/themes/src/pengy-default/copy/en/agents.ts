/** What the app says about the agents that work in a chat beside the main one. */
export default {
  member: 'Member',
  avatarWorking: (initials: string | number | null | undefined) => `${initials}, working`,
  jumpToQuoted: 'Go to the quoted message',
  mention: {
    title: 'Mention',
    hint: 'Enter to add. The member joins this chat and works on its documents.',
    personaHint: (name: string) => `Enter to add. ${name} answers this message.`
  },
  replying: {
    one: 'is replying',
    two: (second: string | number | null | undefined) => `and ${second} are replying`,
    more: (count: string | number | null | undefined) => `and ${count} others are replying`
  }
};
