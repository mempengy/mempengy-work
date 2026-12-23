export default {
  seconds: (seconds: string | number) => `${seconds}s`,
  cancel: 'Cancel',
  send: 'Send',
  done: 'Done',
  skip: 'Skip',
  back: 'Back',
  next: 'Next',
  copy: 'Copy',
  copied: 'Copied',
  save: 'Save',
  optional: '(optional)',
  connecting: 'Connecting…',
  recommended: '(recommended)',
  starting: 'Starting…',
  tryAgain: 'Try again',
  chooseFile: 'Choose file…',
  saving: 'Saving…',
  saveKeys: '⌘↵ to save',
  thisFolder: 'this folder',
  saved: ' Saved',
  discard: 'Discard',
  loading: 'Loading…',
  noneDot: 'None.',
  add: 'Add',
  all: 'All',
  update: 'Update',
  adding: 'Adding…',
  version: (version: string | number | null | undefined) => `v${version}`,
  noMatch: (query: string | number | null | undefined) => `Nothing matches “${query}”.`,
  showMore: (limit: string | number | null | undefined) => `Show more (${limit})`,
  name: 'Name',
  close: 'Close',
  connect: 'Connect',
  refresh: 'Refresh',
  checking: 'Checking…',
  continue: 'Continue',
  confirm: 'Confirm',
  fetching: 'Fetching…',
  history: {
    earlier: 'Earlier versions',
    none: 'No earlier versions yet.',
    title: 'Version history'
  },
  versionN: (version: string | number | null | undefined) => `Version ${version}`,
  closeTab: 'You can close this tab.',
  delete: ' Delete',
  opening: 'Opening…',
  full: 'Full',
  source: ' Source',
  preview: ' Preview',
  sourceTab: 'Source',
  previewTab: 'Preview',
  dismiss: 'Dismiss',
  hide: 'Hide',
  show: 'Show',
  undo: 'Undo',
  redo: 'Redo',
  rename: 'Rename',
  deleteAction: 'Delete',
  saveChanges: 'Save changes',
  open: 'Open',
  more: 'More',
  new: 'New',
  stop: 'Stop',
  deleting: 'Deleting…',
  stopInline: ' Stop',
  finished: 'Finished',
  create: 'Create',
  working: 'Working',
  time: {
    seconds: (seconds: string | number | null | undefined) => `${seconds}s`,
    justNow: 'just now',
    minAgo: (min: string | number | null | undefined) => `${min} min ago`,
    hourAgo: (hours: number) => `${hours} h ago`,
    minutesSeconds: (minutes: number, seconds: number) => `${minutes}m ${seconds}s`,
    hoursMinutes: (hours: number, minutes: number) => `${hours}h ${minutes}m`,
    shortMinutes: (minutes: string | number | null | undefined) => `${minutes}m`,
    shortHours: (hours: string | number | null | undefined) => `${hours}h`,
    yesterday: 'Yesterday'
  },
  newInline: ' New',
  failed: 'Failed',
  stopped: 'Stopped',
  closeThisTab: 'Close this tab.',
  modes: {
    work: {
      label: 'Work',
      hint: 'Documents, research and files. Writes reports, slides and spreadsheets.'
    },
    code: {
      label: 'Code',
      hint: 'A coding agent in your project folder. Reads, edits and tests code.'
    }
  },
  permissions: {
    ask: {
      label: 'Ask first',
      hint: (name: string) => `${name} checks with you before it changes files, runs commands, acts on web pages or uses connectors.`
    },
    edits: {
      label: 'Auto-approve edits',
      hint: (name: string) =>
        `${name} edits workspace files and runs sandboxed commands on its own. Network access, git changes and connectors still need your OK.`
    },
    auto: {
      label: 'Auto-approve everything',
      hint: (name: string) => `${name} only asks before installing or removing skills, plugins and connectors. Commands run with your full permissions.`
    }
  },
  search: {
    exa: {
      label: 'Exa',
      hint: 'Exa API key',
      docs: 'Neural and keyword web search API.'
    },
    tavily: {
      label: 'Tavily',
      docs: 'Search API built for AI agents.'
    },
    brave: {
      label: 'Brave Search',
      docs: 'Fast web search API (free tier available).'
    },
    searxng: {
      label: 'SearXNG (self-hosted)',
      docs: 'Uses the JSON API (/search?format=json).'
    },
    duckduckgo: {
      label: 'DuckDuckGo (free, no key)',
      docs: 'May be blocked on some networks or rate-limited.'
    }
  },
  you: 'You'
};
