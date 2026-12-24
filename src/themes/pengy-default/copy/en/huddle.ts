import { plural } from './plural';

export default {
  claim: {
    editingBy: (who: string | number | null | undefined) => `${who} is editing`,
    page: 'the page',
    release: 'Release',
    releaseAll: 'Release all',
    releaseAllFrom: (name: string) => `Release all from ${name}`,
    releaseFrom: (name: string, part: string | number | null | undefined) => `Release ${part} from ${name}`,
    node: (part: string | number | null | undefined) => `node ${part}`,
    slide: (part: string | number | null | undefined) => `slide ${part}`,
    editing: (name: string, part: string | number | null | undefined) => `${name} is editing ${part}`,
    activeEdits: 'Active edits',
    lockedCount: (count: number) => `${count} locked`,
    agentsCount: (count: number) => plural(count, 'agent'),
    sectionsCount: (count: number) => plural(count, 'section'),
    slidesCount: (count: number) => plural(count, 'slide'),
    rangesCount: (count: number) => plural(count, 'range'),
    partsCount: (count: number) => plural(count, 'part'),
    editingCount: (unitLabel: string) => `editing ${unitLabel}`,
    filterPlaceholder: 'Filter active edits…',
    noMatching: 'No matching active edits.',
    clickToJump: 'Click a section to jump to it',
    lockedNotice: (name: string) => `${name} is editing this section`
  },
  trace: {
    stopNamed: (name: string | number | null | undefined) => `Stop ${name}`,
    waiting: (name: string | number | null | undefined) => `${name} is waiting for a message`,
    label: 'Thinking and tool calls during Huddle',
    answering: (name: string | number | null | undefined) => `${name} is answering your question.`,
    working: (name: string | number | null | undefined) => `${name} is working. You can steer Huddle from the chat.`,
    failed: (detail?: string) => `The model call failed${detail ? `: ${detail}` : ''}`,
    retry: (detail?: string) => `The provider asked for a retry${detail ? `: ${detail}` : ''}`,
    empty: (name: string | number | null | undefined) => `Nothing yet. When ${name} thinks or uses a tool during Huddle, it shows here.`
  },
  queue: {
    waitingForTurn: 'Waiting for a turn'
  },
  status: {
    idle: 'Idle',
    blocked: 'Blocked',
    thinking: 'Thinking',
    moderating: 'Moderating',
    waitingTurn: 'Waiting for a turn',
    waitingExperts: 'Waiting for the experts'
  },
  experts: {
    title: 'Huddle',
    now: 'Now',
    earlier: 'Earlier',
    none: 'No experts yet',
    keep: 'Make permanent',
    inHuddle: (count: string | number | null | undefined) => `${count} taking part`,
    fromEarlier: (count: string | number | null | undefined) => `${count} from earlier`,
    added: (name: string | number | null | undefined) => `${name} is now one of your experts.`,
    doneEdited: (count: number) => `Done · last edited ${plural(count, 'document')}`,
    detail: 'Everyone who joins this conversation shows up here.',
    noneDetail: 'Start Huddle, or @-mention an expert in a message, and they show up here.'
  },
  expert: 'Expert',
  moderator: 'Moderator',
  openWorkLog: (name: string | number | null | undefined) => `Open ${name}'s work log`,
  hats: {
    look: 'Look',
    model: 'Model',
    colour: 'Colour',
    outfit: 'Outfit',
    preset: 'Preset',
    yours: 'Yours',
    headwear: 'Headwear',
    eyewear: 'Eyewear',
    prop: 'Prop',
    suggestLook: 'Suggest a look',
    experts: 'Experts',
    presets: 'Presets',
    save: 'Save expert',
    new: ' New expert',
    instructions: 'Instructions',
    newExpertTitle: 'New expert',
    all: ' All experts',
    chatModel: "Chat's model",
    copyName: (name: string | number | null | undefined) => `${name} copy`,
    search: 'Search experts',
    role: 'Role, in one line',
    colourN: (number: string | number | null | undefined) => `Colour ${number}`,
    duplicate: ' Duplicate to edit',
    theChatModel: "The chat's model",
    outfitIs: (outfit: string | number | null | undefined) => `Outfit: ${outfit}`,
    addRole: 'Add a one-line role',
    saved: (name: string) => `Saved ${name}.`,
    headwearIs: (headwear: string | number | null | undefined) => `Headwear: ${headwear}`,
    eyewearIs: (eyewear: string) => `Eyewear: ${eyewear}`,
    propIs: (prop: string) => `Prop: ${prop}`,
    noMatch: (query: string | number | null | undefined) => `No expert matches "${query}".`,
    emptyTitle: 'Make an expert that knows your work',
    emptyDetail: 'Start from a preset or from scratch.',
    instructionsHint: 'Instructions: what it looks for and how it works',
    presetNote: ' Presets are read only. Duplicate one to change it.',
    expertsDetail: 'Each expert has one area to look after. Pick which ones join when you start Huddle.'
  },
  limits: {
    title: 'Limits',
    detail: 'How much a Huddle session may spend, how many experts work at once, and how long they go back and forth.'
  },
  budget: {
    label: 'Huddle token budget',
    parallel: 'Maximum parallel agents',
    hatch: 'Hatch experts on the fly',
    thread: 'Messages per expert thread',
    threadDetail:
      'The most messages in one thread between two experts, counting the question. When a thread is full, the facilitator is told. A change applies at once.',
    depth: 'Longest chain between experts',
    depthDetail:
      'How many messages may follow from one another before experts can no longer ask or wake each other. Thread replies count, so set this higher than the thread limit if experts should ask again after a full thread. A change applies at once.',
    title: 'Token budget per Huddle session',
    mostHatched: 'Most experts hatched in one chat',
    unlimited: 'Unlimited',
    parallelDetail: 'No more than this many experts work at the same time. The others wait for a free place. Fewer is gentler on rate limits and cost.',
    hatchDetail:
      'When no expert fits the problem, the facilitator defines one. A hatched expert stays in that chat, so you can @-mention it again for as long as the chat exists, and you can make it permanent.',
    detail:
      'A Huddle session pauses and asks before it passes this many tokens, counting every member. Tokens read from the cache count at a tenth. Unlimited never pauses it, so a Huddle session can run up a large bill: use it with care. Applies to Huddle sessions you start from now on.'
  },
  questionCard: {
    asks: (name: string) => `${name} asks`,
    advises: (name: string) => `${name} recommends:`,
    why: 'Why it matters:',
    skip: 'Use your judgment',
    send: 'Send'
  },
  budgetCard: {
    header: 'Huddle paused',
    title: 'This Huddle used its token budget. How should it continue?',
    used: (used: string, budget: string) => `${used} of ${budget} tokens used. Experts are paused.`,
    addTokens: (amount: string) => `Add ${amount} tokens`,
    addTokensDetail: 'Continue, and ask again when those run out.',
    removeLimit: 'Remove the limit for this Huddle',
    removeLimitDetail: 'Finish without pausing again.',
    summarize: 'Stop and summarize',
    summarizeDetail: 'Experts wrap up and you get the results so far.'
  },
  dialog: {
    goal: 'Goal',
    saveTeam: 'Save team',
    teams: 'Saved teams',
    inHuddle: '(in Huddle)',
    noLimit: 'no token limit',
    savedTeam: (name: string | number | null | undefined) => `Saved team ${name}.`,
    deleteTeam: (name: string | number | null | undefined) => `Delete team ${name}`,
    saveAs: 'Save these experts as a team…',
    goalHint: 'What should Huddle settle or produce?',
    intro: (name: string | number | null | undefined) => `Experts join this chat and work on its documents with ${name}.`,
    stopsAt: (budget: string | number | null | undefined) => `stops at ${budget} tokens`,
    summary: (total: number, cost: string | number, limit: string) => `${total} member${total === 1 ? '' : 's'} · about ${cost}× a normal reply · ${limit}`
  },
  member: 'Member',
  messages: {
    minutes: (minutes: string | number | null | undefined) => `${minutes} min`,
    viewLog: 'View work log',
    jumpToQuoted: 'Go to the quoted message',
    joined: (name: string) => `${name} joined the Huddle`,
    left: (name: string) => `${name} left the Huddle`,
    underMinute: 'under a minute',
    ended: (parts: string | number | null | undefined) => `Huddle ended · ${parts}`,
    hours: (hours: number, minutes: number) => `${hours} h ${minutes} min`,
    started: (at: string | number | null | undefined) => `Huddle started${at}`,
    budget: (amount: string) => `${amount} token budget`
  },
  workLogOf: (name: string | number | null | undefined) => `${name} · Work log`,
  roster: {
    resume: 'Resume',
    end: 'End Huddle',
    forceStop: 'Force stop',
    allIdle: 'Everyone is idle',
    waitingForYou: 'Waiting for your answer',
    endSummary: 'End with summary',
    noLimit: ' tokens, no limit',
    progress: (done: string | number | null | undefined, total: string | number | null | undefined) => `${done} of ${total} done`,
    moreWorking: (count: string | number | null | undefined) => `+${count} more working`,
    memberOpen: (name: string | number | null | undefined, status: string | number | null | undefined) => `${name}, ${status}. Open its work`,
    stopNow: 'Stop every run now and end Huddle without a summary',
    tokensTitle: 'Tokens used by this Huddle session, against its budget. Cached tokens count at a tenth.',
    remove: 'Remove from huddle',
    wrapping: 'Wrapping up while members finish their current edits',
    memberMenu: (name: string | number | null | undefined, status: string | number | null | undefined) =>
      `${name}: ${status}. Click to open its work; right-click for more`,
    budgetUsed: 'Paused: token budget used.',
    paused: 'Huddle paused. Members stopped mid-task; no edits were left half-done.'
  },
  avatarWorking: (initials: string | number | null | undefined) => `${initials}, working`,
  mention: {
    title: 'Mention',
    hint: 'Enter to add. The member joins this chat and works on its documents.',
    personaHint: (name: string) => `Enter to add. ${name} answers this message.`
  },
  replying: {
    stopMany: (count: number) => `Stop ${count} experts`,
    stopped: (names: string[]) => `You stopped ${names.join(', ')}`,
    one: 'is replying',
    two: (second: string | number | null | undefined) => `and ${second} are replying`,
    more: (count: string | number | null | undefined) => `and ${count} others are replying`
  },
  workLog: 'Work log',
  personaWorkLog: (name: string | number | null | undefined) => `${name} · Work log`,
  openWorkLogNamed: (name: string | number | null | undefined) => `${name}: open its work log`,
  profile: {
    openLog: 'Open work log',
    hatchedRole: 'Hatched expert',
    earlierStatus: 'Done · earlier huddle',
    notInChat: 'Not in this chat',
    moderatorBio: 'Coordinates the experts, tracks the budget, and summarizes decisions for you.'
  },
  presets: {
    legal: {
      name: 'Legal',
      short: 'Flags contract and compliance risks'
    },
    critic: {
      name: 'Critic',
      short: 'Challenges assumptions and finds weak spots'
    },
    editor: {
      name: 'Editor',
      short: 'Makes it clear and short'
    },
    designer: {
      name: 'Designer',
      short: 'Improves structure and visuals'
    },
    researcher: {
      name: 'Researcher',
      short: 'Finds and checks sources'
    },
    finance: {
      name: 'CFO',
      short: 'Checks numbers, costs and margins'
    }
  }
};
