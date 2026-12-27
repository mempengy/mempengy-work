import { theme } from '../../theme';

export default {
  project: {
    main: 'Main',
    workspace: 'Workspace',
    folders: 'Folders',
    locate: 'Locate…',
    change: 'Change…',
    name: 'Project name',
    new: 'New project',
    create: 'Create project',
    settings: 'Project settings',
    foldersOptional: 'Folders (optional)',
    stopAllowing: (command: string | number | null | undefined) => `Stop allowing ${command}`,
    instructions: 'Project instructions',
    remove: 'Remove from project',
    missingFolder: (folder: string | number | null | undefined) => `Can't find this folder: ${folder}`,
    allowedCommands: 'Commands that run without asking',
    nameExample: 'e.g. Q4 Launch, Website Redesign',
    addFolder: 'Add folder…',
    removeNamed: (folder: string | number | null | undefined) => `Remove ${folder} from project`,
    folderTaken: 'That folder is already in the project.',
    chooseFolder: 'Choose the folder this project works in.',
    setMain: 'Set as main',
    noFolder: `No folder added. Files stay in ${theme.brand.shortName}’s own storage.`,
    mainNote: (name: string | number | null | undefined) => `Commands run in the main folder. ${name} can read and edit all of them.`,
    allowedNote: 'Added from the approval card with “Always allow”. They still run in the sandbox.',
    instructionsExample: 'Optional context, conventions, or rules that apply to every chat in this project…',
    workDetail: 'Projects group related chats, share instructions, and can optionally use folders on disk.',
    overlap: (picked: string | number | null | undefined, clash: string | number | null | undefined) =>
      `${picked} overlaps ${clash}. A project's folders cannot contain one another.`,
    codeDetail: 'A code project works in a folder on your computer. Chats in it read, edit and run commands there.',
    cloudWorkNote: 'Files are stored in your cloud folder automatically. You can drag and drop files into the project anytime.',
    cloudCodeFolder: 'Repository URL or server folder',
    cloudCodePlaceholder: 'https://github.com/org/repo.git or /path/on/server',
    cloudCodeHint: 'Paste a Git repository URL to clone it, or enter an existing folder path on the server.',
    notCode: 'The selected folder did not resolve to a Code project. Please select it again.'
  },
  workspace: {
    new: 'New workspace',
    rename: 'Rename workspace',
    create: 'Create workspace',
    createIn: (place: string) => `Create in ${place}`,
    location: 'Location',
    example: 'e.g. Work, Personal, Client Acme',
    detail: 'Workspaces organize your projects without requiring a folder on disk.'
  },
  search: {
    esc: 'esc',
    title: 'Search',
    open: '↵ open',
    groups: {
      chats: 'Chats',
      recent: 'Recent',
      actions: 'Actions',
      artifacts: 'Artifacts',
      files: 'Files',
      projects: 'Projects'
    },
    plugins: 'Plugins',
    close: 'esc close',
    newChat: 'New chat',
    settings: 'Settings',
    navigate: '↑↓ navigate',
    sidebar: 'Toggle sidebar',
    setup: 'Run setup again',
    panel: 'Toggle side panel',
    panelFullWidth: 'Toggle full-width panel',
    noResults: (query: string | number | null | undefined) => `No results for “${query}”`,
    placeholder: 'Search chats, projects and actions',
    project: 'Project'
  }
};
