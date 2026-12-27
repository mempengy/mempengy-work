import words from './words';

/** Everything the huddle says in its own words: the chat, the settings, the tabs and the errors it gives. */
export const huddleCopy = {
  ...words,
  /** The chip over the composer while the user talks to one expert. */
  focus: {
    stop: (name: string) => `Stop talking to ${name}`,
    talkingTo: (name: string) => `Talking to ${name}`
  },
  commandHint: 'Turn Huddle mode on or off: experts join and work on your request',
  tools: {
    huddle_start: {
      done: 'Started a Huddle',
      doing: 'Starting a Huddle'
    },
    huddle_add: {
      done: 'Added an expert to the Huddle',
      doing: 'Adding an expert to the Huddle'
    },
    huddle_remove: {
      done: 'Removed {x} from the Huddle',
      doing: 'Removing {x} from the Huddle',
      unnamed: 'an expert'
    },
    huddle_end: {
      done: 'Ended the Huddle',
      doing: 'Ending the Huddle'
    },
    huddle_tell: {
      done: 'Sent a message to {x}',
      doing: 'Writing a message to {x}',
      unnamed: 'an expert'
    },
    huddle_post: {
      done: 'Posted to the Huddle',
      doing: 'Writing a post for the Huddle'
    },
    huddle_ask: {
      done: 'Asked {x} a question',
      doing: 'Asking {x} a question',
      unnamed: 'an expert'
    },
    huddle_reply: {
      done: 'Replied to a question',
      doing: 'Replying to a question'
    },
    huddle_ask_user: {
      done: 'Asked you a question',
      doing: 'Asking you a question'
    },
    huddle_user_answered: {
      done: 'Noted your answer',
      doing: 'Noting your answer'
    },
    huddle_done: {
      done: 'Reported back',
      doing: 'Reporting back'
    },
    huddle_suggest: {
      done: 'Suggested a Huddle',
      doing: 'Suggesting a Huddle'
    },
    huddle_hatch: {
      done: 'Hatched {x}',
      doing: 'Hatching {x}',
      unnamed: 'an expert'
    },
    huddle_experts: {
      done: 'Checked the experts',
      doing: 'Checking the experts'
    }
  },
  chatDialog: {
    who: 'Who joins',
    editHats: 'Edit hats',
    start: 'Start Huddle',
    startLower: 'Start huddle',
    addTo: 'Add to Huddle',
    add: (name: string | undefined) => `Add ${name ?? 'expert'}`,
    dontAdd: "Don't add",
    session: 'Huddle session',
    hideBrief: 'Hide full brief',
    showBrief: 'Show full brief',
    onCall: 'joins when called',
    include: (name: string) => `Include ${name}`,
    solo: (name: string) => `Just you and ${name}`,
    cost: (cost: string | number) => `About ${cost}× a normal reply`,
    nothingStarts: 'Nothing starts until you say so.',
    tell: (name: string) => `Tell ${name} what to change`,
    tellPlaceholder: (name: string) => `Tell ${name} what to change…`,
    pick: 'Pick who joins',
    proposes: (name: string, adding: boolean) => `${name} ${adding ? 'wants to add an expert' : 'proposes a Huddle session'}`
  },
  mode: {
    title: 'Huddle',
    running: 'A Huddle session is running in this chat',
    on: 'Huddle mode is on: experts will join this request',
    off: 'Turn on Huddle mode: experts join and work on your request'
  },
  hatchedGroup: (count: number) => `Hatched ${count} expert${count > 1 ? 's' : ''}`,
  planDraft: 'Drafting a Huddle plan',
  settingsTab: {
    label: 'Huddle',
    blurb: (name: string | number | null | undefined) => `The experts ${name} brings into Huddle, and how much a Huddle session may spend.`
  },
  featureTitle: 'Huddle',
  featureDetail: (name: string | number | null | undefined) =>
    `Let ${name} bring a team of experts into a chat. They work on your request together, in parallel. Uses noticeably more tokens than a normal reply.`,
  errors: {
    member: 'Member',
    theUser: 'The user',
    yourJudgment: 'Use your judgment.',
    notNeeded: 'Was not needed.',
    stoppedByUser: 'Stopped by the user.',
    expertQuestions: 'Questions to an expert',
    none: 'This chat has no huddle.',
    pickOne: 'Pick at least one expert.',
    stoppedAtEnd: 'Stopped at the end of the Huddle session.',
    alreadyIn: (name: string) => `${name} is already in this Huddle session.`,
    unfinished: 'Did not finish before the Huddle session ended.',
    running: 'A Huddle session is already running in this chat.'
  },
  expertErrors: {
    teamName: 'A team needs a name.',
    needName: 'An expert needs a name.',
    teamMembers: 'A team needs at least one expert.',
    presetKeep: 'A preset expert cannot be removed.',
    notHatched: 'That expert was not hatched in this chat.',
    nameLimit: 'An expert name can be at most 40 characters.',
    shortLimit: (limit: number) => `An expert description can be at most ${limit} characters.`,
    pickColour: 'Pick one of the eight colours for the expert.',
    presetReadOnly: 'A preset expert cannot be changed. Make a new one instead.',
    needPrompt: 'An expert needs a prompt: what it looks for and how it works.',
    nameClash: (name: string) => `There is already an expert named "${name}". Rename one of them first.`,
    nameTaken: (name: string) => `There is already an expert named "${name}". Pick another name, or use that expert.`,
    personaName: (name: string) => `"${name}" is the main chat's name. Pick another name for the expert.`
  },
  paneTab: 'Huddle',
  hidePrompt: 'Hide prompt',
  showPrompt: 'Show prompt',
  didAsk: (name: string) => `Asked ${name}.`,
  chatGone: 'This chat no longer exists.',
  memberNotification: 'a member'
};
