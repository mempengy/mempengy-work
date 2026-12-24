export default {
  greetings: {
    work: [
      (name?: string) => (name ? `Ready when you are, ${name}` : 'Ready when you are'),
      (name?: string) => (name ? `What’s on your mind, ${name}?` : 'What’s on your mind?'),
      (name?: string) => (name ? `Where should we start, ${name}?` : 'Where should we start?'),
      (name?: string) => (name ? `What are we tackling today, ${name}?` : 'What are we tackling today?'),
      (name?: string) => (name ? `Let’s make something good, ${name}` : 'Let’s make something good'),
      (name?: string) => (name ? `What shall we figure out, ${name}?` : 'What shall we figure out?'),
      (name?: string) => (name ? `Fresh canvas, ${name}` : 'Fresh canvas, fresh start'),
      (name?: string) => (name ? `Let’s break the ice, ${name}` : 'Let’s break the ice')
    ],
    code: [
      (name?: string) => (name ? `Ready when you are, ${name}` : 'Ready when you are'),
      (name?: string) => (name ? `Ready to dive in, ${name}?` : 'Ready to dive in?'),
      (name?: string) => (name ? `What are we shipping today, ${name}?` : 'What are we shipping today?'),
      (name?: string) => (name ? `Let’s build something, ${name}` : 'Let’s build something'),
      (name?: string) => (name ? `What’s next in the codebase, ${name}?` : 'What’s next in the codebase?'),
      (name?: string) => (name ? `Let’s untangle something, ${name}` : 'Let’s untangle something'),
      (name?: string) => (name ? `What are we building, ${name}?` : 'What needs fixing or building?'),
      (name?: string) => (name ? `Fresh ice, clean slate, ${name}` : 'Fresh ice, clean slate')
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
    files: (count: number) => `+${count} file${count > 1 ? 's' : ''}`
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
    placeholderJobs: 'Ask something else while this runs…',
    busy: (name: string) => `${name} is on it. Type to line up your next message.`,
    waitingApproval: 'Waiting on your call above. You can line up a message meanwhile.',
    waitingAnswer: 'Waiting on your answer above. You can line up a message meanwhile.'
  },
  background: {
    passed: 'passed',
    failed: 'failed',
    several: (count: number) => `${count} running in background`,
    view: (name: string) => `View the output of ${name}`,
    stop: (name: string) => `Stop ${name}`
  },
  header: {
    forked: 'Forked',
    newTitle: 'New chat',
    titleLabel: 'Chat title',
    rename: 'Rename chat',
    closePane: 'Close pane',
    dragTitle: 'Drag to split, move, or open in a new window (Option+Drag to duplicate)',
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
    huddle: 'Turn Huddle mode on or off: experts join and work on your request',
    plan: 'Turn plan mode on or off: nothing changes until you approve the plan'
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
    writing: 'Writing',
    summarizing: 'Summarizing our conversation',
    stopped: ' Stopped. Send a message to continue.',
    waitingForYou: 'Waiting for you',
    error: 'Error',
    workingShort: 'Working',
    thinking: 'Thinking',
    summarizingShort: 'Summarizing',
    needsApproval: 'Needs approval'
  },
  list: {
    jumpToRequest: 'Jump to the request',
    jumpToLatest: 'Jump to latest message',
    newReply: 'New reply',
    needsApproval: 'Needs your approval'
  },
  errors: {
    queueFull: 'The queue is full (10 messages).',
    needFolder: 'Choose a project folder first. A code chat works in a folder on your computer.'
  },
  focus: {
    stop: (name: string) => `Stop talking to ${name}`,
    talkingTo: (name: string) => `Talking to ${name}`
  },
  tools: {
    extensions_list: {
      done: 'Checked your skills and plugins',
      doing: 'Checking your skills and plugins'
    },
    skill_read: {
      done: 'Read a skill',
      doing: 'Reading a skill'
    },
    skill_preview: {
      done: 'Looked at a skill on GitHub',
      doing: 'Looking at a skill on GitHub'
    },
    skill_create: {
      done: 'Added the skill {x}',
      doing: 'Adding the skill {x}'
    },
    skill_install: {
      done: 'Installed a skill',
      doing: 'Installing a skill'
    },
    skill_set: {
      done: 'Switched a skill',
      doing: 'Switching a skill'
    },
    skill_remove: {
      done: 'Deleted a skill',
      doing: 'Deleting a skill'
    },
    plugin_inspect: {
      done: 'Looked at the plugin {x}',
      doing: 'Looking at the plugin {x}'
    },
    plugin_add: {
      done: 'Installed the plugin {x}',
      doing: 'Installing the plugin {x}'
    },
    plugin_set: {
      done: 'Switched the plugin {x}',
      doing: 'Switching the plugin {x}'
    },
    plugin_remove: {
      done: 'Removed the plugin {x}',
      doing: 'Removing the plugin {x}'
    },
    marketplace_add: {
      done: 'Added a marketplace',
      doing: 'Adding a marketplace'
    },
    marketplace_refresh: {
      done: 'Refreshed {x}',
      doing: 'Refreshing {x}'
    },
    marketplace_remove: {
      done: 'Removed the marketplace {x}',
      doing: 'Removing the marketplace {x}'
    },
    connector_add: {
      done: 'Added the connector {x}',
      doing: 'Adding the connector {x}'
    },
    connector_remove: {
      done: 'Removed the connector {x}',
      doing: 'Removing the connector {x}'
    },
    memory_save: {
      done: 'Saved to memory',
      doing: 'Saving to memory'
    },
    write_docx: {
      done: 'Saved {x}',
      doing: 'Saving {x}'
    },
    write_xlsx: {
      done: 'Saved {x}',
      doing: 'Saving {x}'
    },
    bash: {
      done: 'Ran a command',
      doing: 'Running a command'
    },
    execute: {
      done: 'Ran a command',
      doing: 'Running a command'
    },
    read_file: {
      done: 'Read {x}',
      doing: 'Reading {x}'
    },
    write_file: {
      done: 'Wrote {x}',
      doing: 'Writing {x}'
    },
    edit_file: {
      done: 'Edited {x}',
      doing: 'Editing {x}'
    },
    delete: {
      done: 'Deleted {x}',
      doing: 'Deleting {x}'
    },
    ls: {
      done: 'Listed files',
      doing: 'Listing files'
    },
    glob: {
      done: 'Searched for files',
      doing: 'Searching for files'
    },
    grep: {
      done: 'Searched in files',
      doing: 'Searching in files'
    },
    task: {
      done: 'Delegated a task',
      doing: 'Delegating a task'
    },
    use_tools: {
      done: 'Loaded more tools',
      doing: 'Loading more tools'
    },
    computer_request_access: {
      done: 'Asked to use your apps',
      doing: 'Asking to use your apps'
    },
    computer_list: {
      done: 'Checked the open apps',
      doing: 'Checking the open apps'
    },
    computer_open_app: {
      done: 'Opened {x}',
      doing: 'Opening {x}'
    },
    computer_look: {
      done: 'Looked at {x}',
      doing: 'Looking at {x}'
    },
    computer_zoom: {
      done: 'Zoomed in on {x}',
      doing: 'Zooming in on {x}'
    },
    computer_click: {
      done: 'Clicked in {x}',
      doing: 'Clicking in {x}'
    },
    computer_drag: {
      done: 'Dragged in {x}',
      doing: 'Dragging in {x}'
    },
    computer_scroll: {
      done: 'Scrolled {x}',
      doing: 'Scrolling {x}'
    },
    computer_type: {
      done: 'Typed into {x}',
      doing: 'Typing into {x}'
    },
    computer_key: {
      done: 'Pressed a key in {x}',
      doing: 'Pressing a key in {x}'
    },
    computer_set_value: {
      done: 'Filled in a field in {x}',
      doing: 'Filling in a field in {x}'
    },
    computer_do: {
      done: 'Did several steps in {x}',
      doing: 'Working through steps in {x}'
    },
    computer_menu: {
      done: 'Used a menu in {x}',
      doing: 'Choosing from a menu in {x}'
    },
    browser_navigate: {
      done: 'Opened {x}',
      doing: 'Opening {x}'
    },
    browser_snapshot: {
      done: 'Looked at the page',
      doing: 'Looking at the page'
    },
    browser_click: {
      done: 'Clicked on the page',
      doing: 'Clicking on the page'
    },
    browser_type: {
      done: 'Typed into the page',
      doing: 'Typing into the page'
    },
    browser_screenshot: {
      done: 'Looked at the page',
      doing: 'Looking at the page'
    },
    browser_key: {
      done: 'Pressed a key on the page',
      doing: 'Pressing a key on the page'
    },
    browser_select: {
      done: 'Chose from a list',
      doing: 'Choosing from a list'
    },
    browser_scroll: {
      done: 'Scrolled the page',
      doing: 'Scrolling the page'
    },
    browser_back: {
      done: 'Went back a page',
      doing: 'Going back a page'
    },
    browser_wait: {
      done: 'Waited for the page',
      doing: 'Waiting for the page'
    },
    browser_do: {
      done: 'Did several steps on the page',
      doing: 'Working through steps on the page'
    },
    browser_extract_text: {
      done: 'Read the page',
      doing: 'Reading the page'
    },
    browser_open_tab: {
      done: 'Opened a new tab',
      doing: 'Opening a new tab'
    },
    browser_list_tabs: {
      done: 'Checked the open tabs',
      doing: 'Checking the open tabs'
    },
    browser_close_tab: {
      done: 'Closed a tab',
      doing: 'Closing a tab'
    },
    browser_show: {
      done: 'Showed a tab',
      doing: 'Showing a tab'
    },
    browser_hide: {
      done: 'Hid a tab',
      doing: 'Hiding a tab'
    },
    artifact_create: {
      done: 'Created {x}',
      doing: 'Creating {x}',
      unnamed: 'a document'
    },
    flow_create: {
      done: 'Drew flow “{x}”',
      doing: 'Drawing flow “{x}”'
    },
    flow_update: {
      done: 'Updated the flow',
      doing: 'Updating the flow'
    },
    a2ui_create: {
      done: 'Created visual “{x}”',
      doing: 'Creating visual “{x}”'
    },
    a2ui_update: {
      done: 'Updated the visual',
      doing: 'Updating the visual'
    },
    show_image: {
      done: 'Showed a picture',
      doing: 'Showing a picture'
    },
    show_frame: {
      done: 'Showed {x}',
      doing: 'Showing {x}',
      unnamed: 'a page'
    },
    html_create: {
      done: 'Created canvas “{x}”',
      doing: 'Creating canvas “{x}”'
    },
    html_update: {
      done: 'Updated the canvas',
      doing: 'Updating the canvas'
    },
    office_create: {
      done: 'Created {x}',
      doing: 'Creating {x}',
      unnamed: 'a file'
    },
    office_outline: {
      done: 'Looked at the file',
      doing: 'Looking at the file'
    },
    office_read: {
      done: 'Read part of the file',
      doing: 'Reading part of the file'
    },
    office_find: {
      done: 'Searched the file',
      doing: 'Searching the file'
    },
    office_preview: {
      done: 'Looked at the file',
      doing: 'Looking at the file'
    },
    office_replace: {
      done: 'Replaced text in the file',
      doing: 'Replacing text in the file'
    },
    pptx_edit: {
      done: 'Edited the deck',
      doing: 'Editing the deck'
    },
    pptx_replace_slide: {
      done: 'Redid a slide',
      doing: 'Redoing a slide'
    },
    xlsx_write: {
      done: 'Wrote cells',
      doing: 'Writing cells'
    },
    artifact_section: {
      done: 'Wrote {x}',
      doing: 'Writing {x}',
      unnamed: 'a section'
    },
    artifact_block: {
      done: 'Changed parts of the document',
      doing: 'Changing parts of the document'
    },
    artifact_edit: {
      done: 'Edited the document',
      doing: 'Editing the document'
    },
    artifact_rename: {
      done: 'Renamed an artifact',
      doing: 'Renaming an artifact'
    },
    artifact_read: {
      done: 'Read the document',
      doing: 'Reading the document'
    },
    artifact_lint: {
      done: 'Checked the document’s syntax',
      doing: 'Checking the document’s syntax'
    },
    artifact_list: {
      done: 'Checked the documents',
      doing: 'Checking the documents'
    },
    chat_list: {
      done: 'Checked the other chats',
      doing: 'Checking the other chats'
    },
    chat_search: {
      done: 'Searched past chats',
      doing: 'Searching past chats'
    },
    chat_read: {
      done: 'Read another chat',
      doing: 'Reading another chat'
    },
    read_document: {
      done: 'Read {x}',
      doing: 'Reading {x}',
      unnamed: 'a document'
    },
    search: {
      done: 'Searched the project',
      doing: 'Searching the project'
    },
    find_files: {
      done: 'Looked for files',
      doing: 'Looking for files'
    },
    ast_search: {
      done: 'Searched the code',
      doing: 'Searching the code'
    },
    symbols: {
      done: 'Looked through the code outline',
      doing: 'Looking through the code outline'
    },
    definition: {
      done: 'Found where {x} is defined',
      doing: 'Finding where {x} is defined',
      unnamed: 'a name'
    },
    references: {
      done: 'Found where {x} is used',
      doing: 'Finding where {x} is used',
      unnamed: 'a name'
    },
    git_status: {
      done: 'Checked for changed files',
      doing: 'Checking for changed files'
    },
    git_diff: {
      done: 'Looked at the changes',
      doing: 'Looking at the changes'
    },
    git_log: {
      done: 'Looked at the commit history',
      doing: 'Looking at the commit history'
    },
    git_show: {
      done: 'Looked at a commit',
      doing: 'Looking at a commit'
    },
    git_blame: {
      done: 'Checked who last changed {x}',
      doing: 'Checking who last changed {x}',
      unnamed: 'a file'
    },
    git_add: {
      done: 'Staged changes',
      doing: 'Staging changes'
    },
    git_commit: {
      done: 'Committed changes',
      doing: 'Committing changes'
    },
    git_switch: {
      done: 'Switched to the branch {x}',
      doing: 'Switching to the branch {x}'
    },
    spawn_worker: {
      done: 'Started the worker {x}',
      doing: 'Starting the worker {x}'
    },
    worker_status: {
      done: 'Checked on the workers',
      doing: 'Checking on the workers'
    },
    worker_merge: {
      done: 'Merged the work of {x}',
      doing: 'Merging the work of {x}',
      unnamed: 'a worker'
    },
    worker_discard: {
      done: 'Discarded the worker {x}',
      doing: 'Discarding the worker {x}'
    },
    bash_start: {
      done: 'Started a background command',
      doing: 'Starting a background command'
    },
    bash_output: {
      done: 'Read the output of a background command',
      doing: 'Reading the output of a background command'
    },
    bash_status: {
      done: 'Checked on background commands',
      doing: 'Checking on background commands'
    },
    bash_kill: {
      done: 'Stopped a background command',
      doing: 'Stopping a background command'
    },
    run_checks: {
      done: 'Ran the project checks',
      doing: 'Running the project checks'
    },
    propose_instructions: {
      done: 'Suggested a project instruction',
      doing: 'Suggesting a project instruction'
    },
    write_todos: {
      done: 'Updated the to-do list',
      doing: 'Updating the to-do list'
    },
    ask_user: {
      done: 'Asked you a question',
      doing: 'Preparing a question for you'
    },
    exit_plan: {
      done: 'Presented a plan',
      doing: 'Writing a plan'
    },
    a2ui_show: {
      done: 'Showed a visual',
      doing: 'Preparing a visual'
    },
    flow_patch: {
      done: 'Edited a flow',
      doing: 'Editing a flow'
    },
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
    },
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
    memory_forget: {
      done: 'Forgot a note',
      doing: 'Forgetting a note'
    },
    artifact_claim: {
      done: 'Reserved {x}',
      doing: 'Reserving {x}',
      slide: (number: string) => `slide ${number}`,
      page: 'the page',
      unnamed: 'a part to edit'
    },
    artifact_release: {
      done: 'Released {x}',
      doing: 'Releasing {x}',
      unnamed: 'a reserved part'
    },
    artifact_comments: {
      done: 'Read the comments',
      doing: 'Reading the comments'
    },
    artifact_comment_reply: {
      done: 'Replied to a comment',
      doing: 'Replying to a comment'
    },
    artifact_comment_resolve: {
      done: 'Resolved a comment',
      doing: 'Resolving a comment'
    },
    huddle_hatch: {
      done: 'Hatched {x}',
      doing: 'Hatching {x}',
      unnamed: 'an expert'
    },
    huddle_experts: {
      done: 'Checked the experts',
      doing: 'Checking the experts'
    },
    artifact_comment_add: {
      done: 'Commented on the document',
      doing: 'Commenting on the document'
    }
  },
  wants: {
    run: 'run a command',
    startBackground: 'start a background command',
    write: (file: string) => `write ${file || 'a file'}`,
    edit: (file: string) => `edit ${file || 'a file'}`,
    delete: (file: string) => `delete ${file || 'a file'}`,
    seeApps: 'see which apps and windows are open',
    anApp: 'an app',
    use: (name: string) => `use ${name}`,
    app: {
      computer_open_app: (app: string) => `open ${app}`,
      computer_look: (app: string) => `look at ${app}`,
      computer_zoom: (app: string) => `look at ${app}`,
      computer_click: (app: string) => `click in ${app}`,
      computer_drag: (app: string) => `drag in ${app}`,
      computer_scroll: (app: string) => `scroll ${app}`,
      computer_type: (app: string) => `type into ${app}`,
      computer_key: (app: string) => `press keys in ${app}`,
      computer_set_value: (app: string) => `fill in a field in ${app}`,
      computer_do: (app: string) => `do several steps in ${app}`,
      computer_menu: (app: string) => `use a menu in ${app}`,
      other: (app: string) => `use ${app}`
    }
  },
  attachments: {
    remove: (name: string) => `Remove ${name}`
  },
  history: {
    label: 'Chat history',
    response: (number: string | number) => `Assistant response ${number}`,
    sideResponse: (number: string | number) => `Assistant response ${number}`
  },
  changes: {
    hide: 'Hide changes',
    view: 'View changes',
    partial: 'Some changes may not be listed.',
    showMore: (count: string | number) => `Show ${count} more`,
    changed: (count: number, more: boolean) => `Changed ${count}${more ? '+' : ''} ${count === 1 ? 'file' : 'files'}`
  },
  compact: {
    done: 'Earlier messages summarized',
    runningDetail: "Summarizing older messages so the conversation fits the model's context window.",
    doneDetail: "Older messages were summarized so the conversation fits the model's context window. The full history is still here."
  },
  git: {
    worktree: 'worktree',
    worktreeTitle: 'Worktree',
    noBranch: 'no branch',
    noUpstream: 'no upstream',
    detached: 'detached HEAD',
    ahead: (count: string | number) => `${count} ahead`,
    behind: (count: string | number) => `${count} behind`,
    separateWorktree: 'in a separate worktree',
    tracking: (name: string) => `tracking ${name}`,
    showChanges: (detail: string) => `${detail}. Show changes`,
    branch: (label: string, count: number) => `Branch ${label}, ${count ? `${count} uncommitted` : 'clean'}`,
    counts: (staged: string | number, unstaged: string | number, untracked: string | number) => `${staged} staged, ${unstaged} modified, ${untracked} untracked`
  },
  model: {
    changedTo: ' to ',
    changedFrom: 'Model changed from ',
    buildUnavailable: (build: string, fallback: string) => `${build} is unavailable, so the builder runs on ${fallback}`,
    connect: 'Connect a provider',
    needed: (name: string) => `${name} needs a model to think with. Connect a provider to start.`
  },
  wake: {
    job: (name: string, status: string) => `${name} ${status === 'exited' ? 'finished' : 'failed'}`,
    worker: (name: string, status: string) => `Worker ${name} ${status === 'done' ? 'finished' : 'failed'}`
  },
  plan: {
    title: 'Plan',
    stopped: 'Stopped',
    progress: (done: string | number, total: string | number) => `${done} of ${total}`
  },
  quote: {
    quote: ' Quote',
    side: ' Ask in side chat',
    sideTitle: 'Start a side chat from this passage',
    waitFirst: 'Wait for the main chat to finish first'
  },
  rewind: {
    conversationOnly: 'Conversation only',
    title: 'Rewind this chat',
    both: 'Conversation and files',
    missing: (dir: string) => `Can't find ${dir}, so its files will stay as they are.`,
    warning: 'Only files this chat changed are touched. Edits you made to those same files since will be lost.',
    changed: (count: number) => `${count} file${count === 1 ? '' : 's'} changed since this message.`
  },
  trace: {
    reportedBack: 'Reported back'
  },
  actions: {
    forkHere: 'Fork from here',
    askSide: 'Ask in side chat',
    copyMessage: 'Copy message'
  },
  thought: {
    done: 'Thought',
    thinking: 'Thinking',
    duration: (time: string) => `Thought for ${time}`
  },
  user: {
    you: 'You',
    replyTo: 'Reply to ',
    rewindEdit: 'Rewind & edit',
    rewindEditLabel: 'Rewind and edit',
    fork: ' Fork',
    rewind: ' Rewind',
    forkEdit: 'Fork & edit from here',
    forkEditLabel: 'Fork and edit from here'
  },
  computerAccess: {
    title: (name: string) => `${name} wants to use other apps on this Mac`,
    apps: (apps: string) => `Apps it plans to use: ${apps}.`,
    scope: 'Allowing lets it see and control your apps, not only those named. High-risk apps are asked about by name.',
    highRisk: (apps: string) => `High-risk: ${apps}`,
    highRiskWarning: 'Apps like this can run commands, reach your accounts and passwords, or change your settings.',
    images: 'Screenshots of those apps are sent to your model provider.',
    missing: (permission: string) => `macOS has not given this app ${permission} permission yet, so allowing is not enough.`,
    once: 'Allow this time',
    chat: 'Allow in this chat',
    always: 'Always allow',
    deny: 'Deny'
  },
  approval: {
    allow: 'Allow',
    allowed: 'Allowed',
    showLess: 'Show less',
    unsandboxed: 'Full access to your Mac',
    notAllowed: 'Not allowed',
    always: 'Always allow ',
    hidePrompt: 'Hide prompt',
    showPrompt: 'Show prompt',
    runMine: 'Run my version',
    saveMine: 'Use my version',
    edit: 'Edit',
    everywhere: 'Changed everywhere it appears',
    invalidEdit: 'That could not be read. Check the quotes and commas, then try again.',
    details: 'Technical details',
    replyPlaceholder: (name: string) => `Or tell ${name} what to change…`,
    replyLabel: (name: string) => `Tell ${name} what to change`,
    memoryTitle: 'Remember this for future chats?',
    memoryHint: 'You can delete it any time in Settings.',
    memoryApprove: 'Remember',
    memoryDeny: "Don't remember",
    instructionsTitle: 'Add this to the project instructions?',
    instructionsHint: 'Future chats in this project will follow it.',
    instructionsApprove: 'Add it',
    instructionsDeny: "Don't add",
    skillTitle: (name: string) => `Add the skill “${name}”?`,
    skillForAll: 'Every chat can use it.',
    skillForProject: 'Chats in this folder can use it.',
    skillApprove: 'Add skill',
    skillInstallTitle: 'Install this skill from GitHub?',
    pluginTitle: (name: string) => `Install the plugin “${name}”?`,
    installHint: 'Written by others. Install it only if you trust where it comes from.',
    installApprove: 'Install',
    turnTitle: (name: string, isOn: boolean) => `Turn ${isOn ? 'on' : 'off'} “${name}”?`,
    turnApprove: (isOn: boolean) => (isOn ? 'Turn on' : 'Turn off'),
    skillRemoveTitle: (name: string) => `Delete the skill “${name}”?`,
    skillRemoveHint: 'Its files are deleted.',
    deleteApprove: 'Delete',
    pluginRemoveTitle: (name: string) => `Remove the plugin “${name}”?`,
    pluginRemoveHint: 'Its skills and connectors go with it.',
    removeApprove: 'Remove',
    marketplaceTitle: 'Add this plugin marketplace?',
    marketplaceApprove: 'Add marketplace',
    marketplaceRefreshTitle: (name: string) => `Refresh the marketplace “${name}”?`,
    marketplaceRefreshApprove: 'Refresh',
    marketplaceRemoveTitle: (name: string) => `Remove the marketplace “${name}”?`,
    connectorTitle: (name: string) => `Add the connector “${name}”?`,
    connectorRuns: 'This runs a program on your computer, outside the sandbox.',
    connectorReaches: 'Chats will be able to send data to this server.',
    connectorApprove: 'Add connector',
    connectorRemoveTitle: (name: string) => `Remove the connector “${name}”?`,
    previewGone: 'This preview is no longer available, so installing it will fail.',
    previewLoading: 'Loading what it contains…',
    fromRepository: (repo: string, files: number) => `From ${repo}, ${files} ${files === 1 ? 'file' : 'files'}`,
    saveTitle: (file: string) => `Save “${file}”?`,
    saveApprove: 'Save file',
    replaces: 'If a file with this name exists, it is replaced.',
    changeTitle: (file: string) => `Change “${file}”?`,
    changeApprove: 'Make the change',
    before: 'Before',
    after: 'After',
    sheet: (name: string, count: number) => `${name} · ${count} ${count === 1 ? 'row' : 'rows'}`,
    moreRows: (count: number) => `${count} more ${count === 1 ? 'row' : 'rows'} in technical details`,
    commandTitle: 'Run this on your Mac?',
    backgroundTitle: 'Start this in the background?',
    commandApprove: 'Run it',
    listenHint: 'This lets the server accept connections. Devices on your local network may be able to reach it.',
    allowListenChat: 'Allow servers for this conversation',
    externalTitle: (action: string) => `Allow “${action}”?`,
    externalHint: 'This uses a connected service, and may not be possible to undo.',
    appTitle: (name: string, action: string) => `Let ${name} ${action}?`,
    notNow: 'Not now',
    manyTitle: (count: number) => `Allow these ${count} actions?`,
    allowAll: (count: number) => `Allow all ${count}`,
    more: 'More options',
    needsOk: 'Needs your OK',
    online: 'Internet on · Changes stay in this project',
    outside: 'Outside the sandbox',
    inProject: (name: string) => ` in ${name}`,
    offline: 'No internet · Changes stay in this project',
    edited: 'Allowed, with your changes',
    timeout: (seconds: string | number) => `${seconds}s timeout`,
    deny: "Don't allow",
    editFirst: ' Edit first',
    onceNetwork: ' Allow once, with network',
    allowUnsandboxed: ' Allow and run unsandboxed',
    showAll: (count: number) => `Show all (${count} ${count === 1 ? 'line' : 'lines'})`,
    allowNetworkChatItem: ' Allow network for this conversation',
    runUnsandboxed: 'Run unsandboxed',
    writes: (file: string, count: number) => `Writes ${file} · ${count} ${count === 1 ? 'line' : 'lines'}`,
    allowNetworkChat: 'Allow network for this conversation',
    allowNetwork: 'Allow network for this command',
    otherApp: (name: string) => `This is another app on your Mac. What ${name} sees of it is sent to your model provider.`
  },
  huddle: {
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
  ask: {
    q: 'Q',
    question: 'Question',
    selectAny: '· Select any',
    answered: 'You answered',
    send: 'Send answers',
    next: 'Next question',
    continue: '↵ to continue',
    skipped: 'Questions skipped',
    previous: 'Previous question',
    typeAnswer: 'Type your answer…',
    ownAnswer: 'Or write your own answer…',
    from: (name: string) => `Question from ${name}`,
    keys: (max: string | number) => `1–${max} to choose · ↵ next`
  },
  huddleMode: {
    title: 'Huddle',
    running: 'A Huddle session is running in this chat',
    on: 'Huddle mode is on: experts will join this request',
    off: 'Turn on Huddle mode: experts join and work on your request'
  },
  fork: {
    forking: 'Forking…',
    title: 'Fork chat',
    confirm: 'Fork this chat?',
    detail: 'Create a copy of this conversation to explore a different path.'
  },
  context: {
    subagent: 'the sub-agent',
    full: (pct: string | number) => `${pct}% full`,
    title: 'Context window',
    label: (pct: string | number) => `Context window: ${pct}% full`,
    summarizeNow: 'Summarize now',
    spent: 'Tokens in this chat',
    roles: { design: 'Design', build: 'Build', explore: 'Explore' },
    tokens: (used: string | number, limit: string | number, left: string | number) => `${used} of ${limit} tokens used, about ${left} left.`,
    explain: (name: string) => `When the context gets full, ${name} summarizes older messages so the chat can continue. Your full history stays available.`,
    explainAgent: (name: string) => `When the context gets full, ${name} summarizes older messages so the work can continue. The full log stays available.`
  },
  planMode: {
    title: 'Plan mode',
    on: 'Plan mode is on: nothing changes until you approve the plan',
    off: 'Turn on plan mode: explore and propose a plan before changing anything'
  },
  environment: {
    title: 'Environment',
    open: 'Show environment',
    sandbox: 'Enable command sandbox',
    sandboxLocked: 'Locked while this chat is running.',
    sandboxUnavailable: 'No sandbox is available on this platform.',
    noFolder: 'No folder',
    instructions: 'Instructions',
    memory: 'Memory',
    connectors: 'Connectors',
    connect: 'Connect',
    failed: 'Failed',
    noConnectors: 'No connectors yet',
    changes: 'Changes',
    noChanges: 'None'
  },
  folderMenu: {
    reveal: 'Show in Finder',
    openOnGitHub: 'Open repository on GitHub',
    openRepository: 'Open repository in browser',
    copyPath: 'Copy path',
    change: 'Change project folder…',
    add: 'Add folder…',
    openIn: 'Open in'
  },
  connectorDialog: {
    connected: (tools: number) => `Connected · ${tools} ${tools === 1 ? 'tool' : 'tools'}`,
    authenticate: 'Authenticate',
    reauthenticate: 'Re-authenticate',
    clear: 'Clear authentication',
    fromPlugin: (plugin: string) => `Provided by the ${plugin} plugin`
  },
  instructionsDialog: {
    title: (name: string) => `Instructions for ${name}`,
    shared: 'Everyone on this project',
    personal: 'Only me',
    sharedDetail: 'Saved in the project folder, so it can be committed.',
    personalDetail: 'Stays on this computer, for this project.',
    sharedExample: 'What should anyone working here know?',
    personalExample: (name: string) => `How should ${name} work with you here?`,
    personalLocation: 'Stays in the app, not in your folder',
    createdOnSave: 'Created when you save',
    draft: 'Draft for me',
    drafting: 'Drafting…',
    allProjects: 'Personal instructions'
  },
  permissions: {
    thisChat: 'Permissions in this chat',
    label: (mode: string) => `Permissions: ${mode}`,
    newChats: 'Permissions for new chats',
    sandboxOff: 'The command sandbox is off for this chat.'
  },
  usage: {
    limits: (name: string) => `${name} usage limits`
  },
  time: {
    justNow: 'Just now',
    hours: (count: number) => `${count} hour${count === 1 ? '' : 's'} ago`,
    minutes: (count: number) => `${count} minute${count === 1 ? '' : 's'} ago`
  },
  output: {
    truncated: '\n… (truncated)',
    earlierHidden: '… earlier output hidden\n'
  },
  computer: {
    inUse: (name: string) => `${name} is using your computer`,
    stop: 'Stop',
    showApp: 'Show the app window',
    preview: (app: string) => `The ${app} window`,
    notOnScreen: 'Minimized or hidden'
  },
  browser: {
    openTab: 'Open the tab',
    preview: (title: string) => `The page ${title}`,
    takenOver: 'You have this tab'
  },
  preview: {
    enlarge: 'Make the preview larger',
    shrink: 'Make the preview smaller',
    lastView: 'Last view'
  },
  planApproval: {
    title: 'Approve this plan?',
    change: 'Or say what to change',
    send: 'Send'
  },
  screenshot: {
    larger: 'Make screenshot larger',
    smaller: 'Make screenshot smaller'
  },
  /** A delegation's line, by the kind of helper: what it is doing, and what it did. */
  subagent: {
    builder: { doing: 'Building', done: 'Built' },
    explorer: { doing: 'Exploring', done: 'Explored' },
    reviewer: { doing: 'Reviewing', done: 'Reviewed' },
    researcher: { doing: 'Researching', done: 'Researched' },
    other: { doing: 'Delegating', done: 'Delegated' },
    checks: { passed: 'Checks passed', failed: 'Checks failed', skipped: 'Checks not run' },
    line: (verb: string, task: string) => (task ? `${verb}: ${task}` : verb)
  },
  groups: {
    ranFor: (time: string) => `Ran for ${time}`,
    stopped: (count: number) => `${count} stopped`,
    hatched: (count: number) => `Hatched ${count} expert${count > 1 ? 's' : ''}`,
    searched: (count: number) => (count > 1 ? `Searched ${count} times` : 'Searched once'),
    listed: (count: number) => `Listed ${count} folder${count > 1 ? 's' : ''}`,
    failed: (failed: string | number | null | undefined) => `${failed} failed`,
    browser: (count: string | number | null | undefined) => `Used the browser ${count}×`,
    subagents: (count: number) => `${count} subagent${count > 1 ? 's' : ''}`,
    read: (count: number) => `Read ${count} file${count > 1 ? 's' : ''}`,
    ran: (count: number) => `Ran ${count} command${count > 1 ? 's' : ''}`,
    changed: (count: number) => `Changed ${count} file${count > 1 ? 's' : ''}`,
    otherCalls: (count: number) => `${count} other call${count > 1 ? 's' : ''}`
  },
  actor: {
    you: 'You'
  },
  drafts: {
    plan: 'Drafting a Huddle plan',
    command: 'Writing a command'
  }
};
