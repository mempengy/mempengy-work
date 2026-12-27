export default {
  nav: {
    newChatKeys: '⌘N',
    newChatKeysWeb: '⌘⇧O',
    searchKeys: '⌘K',
    mode: 'Mode',
    search: 'Search',
    plugins: 'Plugins',
    newChat: ' New chat'
  },
  projects: {
    title: 'Projects',
    empty: 'No chats yet',
    create: 'New project',
    newChat: 'New chat in project',
    newChatIn: (name: string) => `New chat in ${name}`,
    options: (name: string) => `Project options for ${name}`,
    menuNewChat: ' New chat',
    delete: ' Delete project',
    settings: ' Project settings…'
  },
  row: {
    working: 'Working',
    noProject: 'No project',
    titleLabel: 'Chat title',
    forkedTitle: 'Forked chat',
    forked: 'Forked chat',
    actions: 'Chat actions',
    moveToProject: 'Move to project',
    waiting: 'Waiting for you',
    moveToWorkspace: 'Move to workspace',
    backgroundTask: 'Background task running',
    fork: ' Fork chat',
    rename: ' Rename chat',
    delete: ' Delete chat',
    forkedFromTitle: (title: string) => `Forked from ${title}`,
    forkedFrom: (title: string) => `Forked from ${title}`,
    export: ' Export chat…',
    dragTitle: 'Drag to split or open in a new window (Cmd+Click to split right)',
    openInAnotherPane: 'Open in another pane of this window',
    openInPanes: (count: number) => `Open in ${count} panes of this window`
  },
  workspaces: {
    title: 'Workspaces',
    one: 'Workspace',
    create: ' New workspace…',
    delete: ' Delete workspace',
    rename: ' Rename workspace…'
  },
  list: {
    noProject: 'No project',
    empty: 'No chats yet',
    newStandalone: 'New standalone chat',
    showLess: 'Show less',
    showMore: (count: number) => `Show ${count} more`
  },
  footer: {
    settings: 'Settings',
    dark: 'Dark mode',
    light: 'Light mode',
    active: 'Active',
    openInDesktop: 'Open in Desktop app',
    connectedClouds: (count: number) => `Connected clouds (${count})`,
    disconnectCloud: 'Disconnect',
    cloudDisconnectFailed: 'Could not disconnect this cloud.',
    signOut: 'Sign out',
    webSignInTitle: (name: string) => `Sign in to ${name}`,
    webSignInHint: 'Enter the access code shown when your server started.',
    accessCodeLabel: 'Access code',
    accessCodePlaceholder: 'Paste access code',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    signInFailed: 'That access code did not work. Check your server terminal and try again.'
  }
};
