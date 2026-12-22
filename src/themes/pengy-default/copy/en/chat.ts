export default {
  greetings: {
    work: [
  (n?: string) => (n ? `Ready when you are, ${n}` : 'Ready when you are'),
  (n?: string) => (n ? `What’s on your mind, ${n}?` : 'What’s on your mind?'),
  (n?: string) => (n ? `Where should we start, ${n}?` : 'Where should we start?'),
  (n?: string) => (n ? `What are we tackling today, ${n}?` : 'What are we tackling today?'),
  (n?: string) => (n ? `Let’s make something good, ${n}` : 'Let’s make something good'),
  (n?: string) => (n ? `What shall we figure out, ${n}?` : 'What shall we figure out?'),
  (n?: string) => (n ? `Fresh canvas, ${n}` : 'Fresh canvas, fresh start'),
  (n?: string) => (n ? `Let’s break the ice, ${n}` : 'Let’s break the ice')
],
    code: [
  (n?: string) => (n ? `Ready when you are, ${n}` : 'Ready when you are'),
  (n?: string) => (n ? `Ready to dive in, ${n}?` : 'Ready to dive in?'),
  (n?: string) => (n ? `What are we shipping today, ${n}?` : 'What are we shipping today?'),
  (n?: string) => (n ? `Let’s build something, ${n}` : 'Let’s build something'),
  (n?: string) => (n ? `What’s next in the codebase, ${n}?` : 'What’s next in the codebase?'),
  (n?: string) => (n ? `Let’s untangle something, ${n}` : 'Let’s untangle something'),
  (n?: string) => (n ? `What are we building, ${n}?` : 'What needs fixing or building?'),
  (n?: string) => (n ? `Fresh ice, clean slate, ${n}` : 'Fresh ice, clean slate')
]
  },
  queue: {
    clear: 'Clear',
    resume: 'Resume',
    sendNow: 'Send now',
    sendTitle: 'Send this message',
    remove: 'Remove from queue',
    queued: (count: number) => `Queued · ${count}`,
    sendNowTitle: 'Stop the current work and send this',
    paused: (count: number) => `Queue paused · ${count}`,
    files: (n: number) => `+${n} file${n > 1 ? 's' : ''}`
  },
  composer: {
    stop: 'Stop',
    send: 'Send',
    attach: 'Attach',
    stopTitle: 'Stop  Esc',
    removeQuote: 'Remove quote',
    queue: 'Add to queue',
    queueTitle: 'Add to queue  Enter',
    dropFiles: 'Drop it here to attach',
    attachTitle: 'Attach files or images',
    emptyTitle: 'Type a message to send',
    placeholderWork: 'What shall we get done?',
    needFolderTitle: 'Choose a project folder to start a code chat',
    placeholderCode: 'Ask about this codebase, or describe what to build…',
    busy: (name: string) => `${name} is on it. Type to line up your next message.`,
    waitingApproval: 'Waiting on your call above. You can line up a message meanwhile.',
    waitingAnswer: 'Waiting on your answer above. You can line up a message meanwhile.'
  },
  header: {
    forked: 'Forked',
    newTitle: 'New chat',
    titleLabel: 'Chat title',
    rename: 'Rename chat',
    from: (title: string) => `from ${title}`,
    openParent: (title: string) => `Open parent chat: ${title}`
  },
  empty: {
    project: 'Project',
    noProject: 'No project',
    workingIn: 'Working in',
    addFolder: 'Add project folder…',
    chooseFolder: 'Choose a project folder',
    askCode: 'What shall we build today?',
    askWork: 'What shall we work on today?',
    newProject: (name: string | null) => `${name} · new project`
  },
  commands: {
    skillsGroup: 'Skills',
    group: 'Commands',
    compact: 'Summarize earlier messages now to free up space',
    huddle: 'Turn Huddle mode on or off: experts join and work on your request'
  },
  suggestions: {
    fix: {
      label: 'Fix a bug',
      text: 'Find and fix the bug: ',
      hint: 'Track down and patch an issue'
    },
    tests: {
      label: 'Write tests',
      text: 'Write tests for ',
      hint: 'Add coverage for a module or fix'
    },
    notes: {
      label: 'Summarize notes',
      hint: 'Turn raw notes into clear actions',
      text: 'Summarize these notes into key takeaways and next steps:\n\n'
    },
    research: {
      label: 'Research a topic',
      hint: 'Gather sources into a crisp brief',
      text: 'Research the topic and write a short brief with sources: '
    },
    document: {
      label: 'Write a document',
      text: 'Write a document about ',
      hint: 'Draft, structure, or polish copy'
    },
    explain: {
      label: 'Explain this project',
      hint: 'Map the architecture and key files',
      text: 'Look through this project and explain how it is structured.'
    }
  },
  status: {
    working: 'Working on it',
    summarizing: 'Summarizing our conversation',
    waiting: 'Waiting for your decision ',
    stopped: ' Stopped. Send a message to continue.'
  },
  list: {
    jumpToRequest: 'Jump to the request',
    jumpToLatest: 'Jump to latest message'
  },
  errors: {
    queueFull: 'The queue is full (10 messages).',
    needFolder: 'Choose a project folder first. A code chat works in a folder on your computer.'
  },
  focus: {
    stop: (name: string) => `Stop talking to ${name}`,
    talkingTo: (name: string) => `Talking to ${name}`
  }
}
