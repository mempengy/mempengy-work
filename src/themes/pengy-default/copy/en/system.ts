import { theme } from '../../theme';

export default {
  browserUnavailable: 'Browser is not available',
  // oxlint-disable-next-line id-denylist -- theme copy key
  data: {
    zipFilter: 'Zip archive',
    importTitle: 'Import data',
    exportTitle: 'Export all data',
    exportFilter: `${theme.brand.persona} export`,
    chooseFirst: 'Choose a file to import first.',
    waitExport: 'Wait for the export to finish first.',
    busy: 'Wait for the current export or import to finish.',
    wrong: (message: string) => `Something went wrong: ${message}`,
    cannotWrite: "Couldn't write to that location. Choose another folder and try again.",
    diskFull: 'Your disk is full. Free up some space and try again. Nothing was saved.',
    imported: (chats: number, skipped: number) => `Imported ${chats} chat${chats === 1 ? '' : 's'}${skipped ? `. Skipped ${skipped} already here` : ''}.`
  },
  skills: {
    chooseTitle: 'Choose a skill folder',
    chooseMessage: 'Choose a folder that contains a SKILL.md',
    unknown: 'Unknown skill.',
    noSkillFile: 'No SKILL.md in this folder.',
    noSkillInFolder: 'That folder has no SKILL.md in it.',
    nameTaken: (name: string) => `There is already a skill called ${name} there.`,
    folderIsLink: 'That folder is a link, which is not allowed.',
    descriptionLimit: 'Keep the description under 1,024 characters.',
    hasLink: 'The skill contains a link, which is not allowed.',
    github: {
      badPath: 'That repository archive contains an invalid path.',
      reviewAgain: 'Review the GitHub skill again before installing it.',
      badRef: 'Use a valid branch, tag or commit for the GitHub ref.',
      changed: 'The skill changed since you reviewed it. Review it again.',
      tooLarge: (max: string | number | null | undefined) => `That skill is too large (limit ${max} files, 10 MB).`,
      relativePath: 'The skill folder must be a relative path inside the repository.',
      noSkillInFolder: 'That folder does not contain a SKILL.md inside this repository.',
      needsName: 'SKILL.md needs a valid lowercase name and a description at the top.',
      enterRepo: 'Enter a public GitHub repository as owner/repository or a github.com URL.',
      none: 'No SKILL.md was found. Enter the path to a skill folder in the repository.',
      multiple: 'This repository has multiple skills. Enter the folder for the skill you want.',
      exists: (dir: string) => `You already have a GitHub skill called ${dir}. Remove it first before adding it again.`
    },
    needsHeader: 'SKILL.md needs a name and a description at the top.',
    fromPlugin: 'This skill comes from a plugin. Manage it in Plugins.',
    builtIn: 'This skill comes with the app and cannot be removed. You can switch it off.',
    folderLink: (name: string) => `The folder contains a link (${name}), which is not allowed.`,
    describe: `Describe when ${theme.brand.shortName} should use this skill.`,
    nameRule: 'Name: lowercase letters, digits and dashes, such as weekly-report.',
    exists: (dir: string) => `You already have a skill called ${dir}. Remove it first to replace it.`,
    folderTooLarge: (max: string | number | null | undefined) => `That folder is too large to be a skill (limit ${max} files, 10 MB).`,
    renameFolder: 'Rename the folder to lowercase letters, digits and dashes, then try again.'
  },
  files: {
    notFile: 'Not a file.',
    untitledDocument: 'Untitled document',
    untitledSpreadsheet: 'Untitled spreadsheet',
    untitledPresentation: 'Untitled presentation',
    noFolder: 'This chat has no folder yet.',
    tooLarge: 'That file is larger than 30 MB.',
    notListed: 'The new file could not be listed.',
    rootFolder: 'Cannot delete a workspace root folder.',
    empty: 'The file is empty.'
  },
  workspaceFolder: 'Choose a workspace folder',
  providers: {
    rejected: 'The provider rejected this key.',
    noOllama: (url: string | number | null | undefined) => `Could not find Ollama at ${url}. Is it running?`,
    keySaved: (warn: string | number | null | undefined) =>
      `Key saved, but the model list could not be loaded (${warn}) ${theme.brand.shortName} will try again next launch.`,
    providerSaved: (warn: string | number | null | undefined) =>
      `Provider saved, but the model list could not be loaded (${warn}) ${theme.brand.shortName} will try again next launch.`,
    unknown: (provider: string | number | null | undefined) => `Unknown provider "${provider}".`,
    unknownInModel: (model: string | number | null | undefined) => `Unknown provider in model id "${model}"`,
    unreachable: (host: string | number | null | undefined) => `Could not reach ${host}.`,
    unreadable: (host: string | number | null | undefined) => `${host} sent an unreadable response.`,
    opencodeGoKey: 'OpenCode Go API key',
    opencodeZenKey: 'OpenCode Zen API key',
    signInOpencode: 'Sign in with OpenCode',
    notConnected: (label: string) => `Not connected to ${label}. Sign in or add an API key in Settings.`,
    signInOpenrouter: 'Sign in with OpenRouter',
    noKey: (provider: string | number | null | undefined) => `No API key saved for ${provider}. Add one in Settings.`,
    ollamaAddress: 'Ollama address',
    apiKey: 'API key'
  },
  chats: {
    markdown: 'Markdown',
    exportTitle: 'Export chat',
    notFound: 'Chat not found.',
    unknownMode: 'Unknown permission mode.',
    sandboxLocked: 'Wait for this chat and its helpers to finish before changing the sandbox.',
    addFolder: 'Add a folder to this project',
    wrongProject: (mode: string | number | null | undefined, from: string | number | null | undefined) => `A ${mode} project cannot hold a ${from} chat.`,
    needProject: 'A code chat needs a project with a linked folder.',
    conversation: 'Conversation',
    messageNotFound: 'Message not found.',
    conversationNotFound: 'Conversation not found.',
    badSideSource: 'Invalid side chat source.',
    sideTitle: (label: string | number | null | undefined) => `Side chat · ${label}`,
    pointGone: 'The selected conversation point is no longer available.',
    noRewindPoint: 'This older message does not have a saved checkpoint to rewind to.',
    noForkPoint: 'This older message does not have a saved checkpoint to fork from.',
    noSidePoint: 'This point does not have a saved checkpoint to start a side chat from.',
    newTitle: 'New chat',
    forkTitle: (title: string) => `${title} (fork)`,
    filesNotRecorded: 'File changes were not recorded for this message, so the files cannot be restored.',
    gone: 'This chat no longer exists.'
  },
  notifications: {
    member: 'a member',
    workerTitle: (name: string) => `Worker · ${name}`,
    jobFailed: 'Background task failed',
    jobStopped: 'Background task stopped',
    jobFinished: 'Background task finished',
    workerParentGone: 'The chat that started this worker is gone.',
    worker: (outcome: string) => `Worker ${outcome}`
  },
  settings: {
    fields: {
      name: 'The name',
      yourName: 'Your name',
      tone: 'The tone of voice'
    },
    emptyKey: 'Empty key',
    emptyToken: 'Empty access token',
    unknownModel: (model: string | number | null | undefined) => `Unknown model "${model}".`,
    providerName: 'Give the provider a name.',
    expertName: (name: string) => `There is already an expert named "${name}". Pick another name.`,
    instructionsLimit: 'Keep it under 20,000 characters.',
    providerNameLimit: 'Keep the name under 40 characters.',
    noVariant: (model: string | number | null | undefined, variant: string | number | null | undefined) => `"${model}" has no variant "${variant}".`,
    tooLong: (label: string | number | null | undefined, max: string | number | null | undefined) => `${label} must be ${max} characters or fewer.`,
    baseUrl: 'The base URL must start with http:// or https://.',
    providerExists: 'A provider with this name and URL already exists.',
    noSecureKey: 'Secure storage is not available on this system; refusing to store the key in plain text.',
    noSecureCredentials: 'Secure storage is not available on this system; refusing to store credentials in plain text.'
  },
  openFolderFirst: 'Open a folder first.',
  plugins: {
    notInstalled: 'Not installed.',
    empty: 'Empty response.',
    languageServers: 'language servers',
    badName: 'Bad plugin name.',
    unrecognised: 'Unrecognised source.',
    unknownMarketplace: 'Unknown marketplace.',
    tooLarge: 'This plugin is too large.',
    tooLargeDownload: 'That download is too large.',
    alreadyAdded: (name: string) => `${name} is already added.`,
    noName: 'The marketplace has no usable name.',
    needsGithub: 'Needs a marketplace hosted on GitHub.',
    pathLeavesRepo: 'The plugin path leaves its repository.',
    pathLeavesMarketplace: 'The plugin path leaves the marketplace.',
    answered: (host: string | number | null | undefined, status: string | number | null | undefined) => `${host} answered ${status}.`,
    reviewAgain: 'Review the plugin again before installing.',
    folderMissing: 'The plugin folder is missing from its source.',
    notListed: 'That plugin is not in a marketplace you added.',
    hasLink: 'The plugin contains a link, which is not allowed.',
    noFile: 'No .claude-plugin/marketplace.json in that repository.',
    renamed: 'The marketplace changed its name, so it was not updated.',
    changed: 'The plugin changed since you reviewed it. Review it again.',
    agents: (count: number) => `${count} agent${count === 1 ? '' : 's'}`,
    notMarketplace: 'That is not a plugin marketplace (no list of plugins found).',
    nothingWorks: `Nothing in this plugin works in ${theme.brand.shortName} yet.`,
    commands: (count: number) => `${count} command${count === 1 ? '' : 's'}`,
    outsideGithub: `Hosted outside GitHub, which ${theme.brand.shortName} cannot fetch yet.`,
    byCommand: `Installed by running a command, which ${theme.brand.shortName} does not do.`,
    enterSource: 'Enter a GitHub repository (owner/name) or an https address ending in .json.',
    needsEnv: (names: string) => `Needs ${names} to be set in your environment.`
  },
  projects: {
    project: 'Project',
    personal: 'Personal',
    workspace: 'Workspace',
    noProject: 'No such project.',
    noWorkspace: 'No such workspace.',
    notFolder: (path: string | number | null | undefined) => `${path} is not a folder.`,
    keepOne: 'Keep at least one workspace.',
    cannotAdd: (path: string | number | null | undefined) => `${path} cannot be added to a project.`,
    needFolder: 'A code project needs a linked folder.',
    chatNeedsFolder: 'A code chat needs a project with a linked folder. Move it into one.',
    folderGone: (dir: string | number | null | undefined) => `The folder ${dir} no longer exists. Link another folder in the project's settings.`,
    overlap: (first: string | number | null | undefined, second: string | number | null | undefined) =>
      `${first} overlaps ${second}. A project's folders cannot contain one another.`,
    hasCodeChats: (count: number) =>
      `This project still has ${count} code chat${count === 1 ? '' : 's'}. Delete them, or move them to another code project, first.`
  },
  memory: {
    empty: 'Nothing to remember.',
    full: (max: string | number | null | undefined) => `Memory is full (${max} notes). Forget some first.`,
    noteLimit: (max: string | number | null | undefined) => `Keep a note under ${max} characters; split it into smaller facts.`
  },
  instructions: {
    draftFailed: 'No draft came back. Check the model in Settings and try again.',
    emptyNote: 'The note is empty.',
    noteLimit: 'Keep a note under 400 characters.',
    limit: (max: string | number | null | undefined) => `Keep it under ${max} characters.`,
    full: (max: string | number | null | undefined) => `The instructions file is full (${max} characters).`
  },
  comments: {
    emptyReply: 'A reply needs some text.',
    emptyComment: 'A comment needs some text.',
    quoteNotFound: 'That wording is not in the document. Copy it exactly as it stands now.',
    userResolves: (id: number) => `The user started comment #${id}, so only they resolve it. Reply with what you did and leave it open.`,
    ambiguousQuote: (places: number) => `The quote stands in ${places} places. Include more of the text around it so that it is unique.`,
    noThread: (id: string | number | null | undefined) => `There is no comment thread #${id}.`
  },
  import: {
    attachments: 'Attachments',
    checking: 'Checking file',
    workspaceFiles: 'Workspace files',
    cancelled: 'Import cancelled.',
    cannotOpen: 'Could not open the file.',
    cannotRead: 'Could not read the file.',
    adding: 'Adding chats and documents',
    missingData: 'This export is damaged: some data is missing.',
    missingParts: 'This export is damaged: some parts are missing.',
    badManifest: 'This export is damaged: its contents list cannot be read.',
    notLike: `This file does not look like a ${theme.brand.persona} export.`,
    unsafePath: 'This file has a part with an unsafe path, so it was not opened.',
    tooManyParts: `This file has too many parts to be a ${theme.brand.persona} export.`,
    checksum: 'This export is damaged: a part does not match its checksum. Nothing was imported.',
    changed: 'This export is damaged or has been changed: its parts do not match its contents list.',
    newer: `This export is from a newer version of ${theme.brand.persona}. Update the app to import it.`,
    notExport: `This file is not a ${theme.brand.persona} export. Choose the .zip that Export all data made.`,
    failed: (message: string) => `The import could not finish, and nothing was changed. ${message}`
  },
  auth: {
    cancelled: 'Sign-in cancelled.',
    failed: (code: string | number | null | undefined) => `Sign-in failed (${code}).`,
    refreshFailed: (status: string | number | null | undefined) => `Token refresh failed (${status}).`,
    denied: 'Sign-in was denied in the browser.',
    deviceFailed: (status: string | number | null | undefined) => `Device sign-in failed (${status}).`,
    tokenFailed: (status: string | number | null | undefined) => `Token exchange failed (${status}).`,
    expired: 'The sign-in code expired. Please try again.',
    unreadable: 'The provider returned an unreadable response.',
    unreadableToken: 'The provider returned an unreadable token response.',
    unreadableRefresh: 'The provider returned an unreadable refresh response.',
    noToken: 'The provider returned a token response without an access token.',
    incompleteDevice: 'The provider returned an incomplete device authorization response.',
    unsafeVerification: 'The provider returned an unsafe verification URL (must use https://).',
    unreachable: (host: string | number | null | undefined, detail: string | number | null | undefined) => `Could not reach ${host}. ${detail}`,
    page: {
      failed: 'Sign-in failed',
      signedIn: 'You are signed in',
      noAuthCode: 'No authorization code was returned.',
      providerReturned: (error: string | number | null | undefined) => `The provider returned: ${error}.`,
      close: `You can close this tab and return to ${theme.brand.shortName}.`,
      mismatch: `This reply does not match the sign-in ${theme.brand.shortName} started. Please try again.`,
      noCode: 'No code came back.',
      serverSaid: (error: string | number | null | undefined) => `The server said: ${error}.`,
      mismatchRetry: `This reply does not match the sign-in ${theme.brand.shortName} started. Try again from ${theme.brand.shortName}.`
    },
    timedOut: 'Sign-in timed out.',
    refused: (error: string | number | null | undefined) => `Sign-in was refused (${error}).`,
    noAuthCodeReturned: 'Sign-in returned no authorization code.',
    noPort: 'Could not determine local callback port.',
    exchangeFailed: (status: string | number | null | undefined) => `Sign-in exchange failed (${status}).`,
    noKey: 'The provider did not return a token or API key.',
    httpsOnly: 'The provider authorization URL must use https://.',
    callbackFailed: (message: string) => `Could not start local sign-in callback: ${message}`,
    unsafeUrl: 'Refusing to open an unsafe sign-in URL.',
    unsupported: (provider: string | number | null | undefined) => `Provider "${provider}" does not support browser sign-in.`,
    required: 'Sign-in required',
    noCodeReturned: 'Sign-in returned no code.',
    unsafeServerUrl: 'The server sent an unsafe sign-in address.',
    portInUse: (port: string | number | null | undefined) => `Port ${port} is in use, so sign-in cannot receive the reply. Close the other app or try again.`,
    answered: (host: string | number | null | undefined, status: string | number | null | undefined) => `${host} answered ${status}.`,
    badVerification: 'OpenCode Console returned an invalid verification URL.',
    incompleteConsole: 'OpenCode Console returned an incomplete device authorization response.',
    unsafeConsoleUrl: 'OpenCode Console returned an unsafe verification URL (must use https://).'
  },
  connectors: {
    needToken: 'Enter the token.',
    checkOauth: 'the OAuth settings',
    checkToken: 'the headers or token',
    timedOut: 'timed out after 20 s',
    checkClient: 'the client ID and secret',
    needTarget: 'Enter a command or a URL.',
    incomplete: 'Sign-in did not complete.',
    needClientId: 'A client secret needs a client ID.',
    noOauth: 'This connector does not use OAuth.',
    exists: (name: string) => `There is already a server called ${name}.`,
    checkAuth: 'whether this server needs a token or OAuth',
    nameRule: 'Name: letters, digits and dashes only (max 32).',
    waiting: 'Already waiting for a sign-in to this connector.',
    needCredentials: 'Client credentials need a client ID and a secret.',
    refused: (what: string | number | null | undefined, detail: string | number | null | undefined) => `The server refused access. Check ${what}. (${detail})`,
    fromPlugin: (owner: string) => `This connector comes from the ${owner} plugin. Turn the plugin off or uninstall it in Plugins.`
  },
  attachments: {
    imageTooLarge: (name: string, max: string | number | null | undefined) => `${name} is over ${max} MB.`,
    documentTooLarge: (name: string, max: string | number | null | undefined) => `${name} is over ${max} MB.`,
    textTooLarge: (name: string, max: string | number | null | undefined) =>
      `${name} is over ${max} KB. Put it in the workspace folder and mention it instead.`,
    binary: (name: string) => `${name} is a binary file. Images, text files, PDF, Word, Excel and PowerPoint can be attached.`
  },
  artifacts: {
    untitled: 'Untitled',
    needName: 'Give it a name.',
    nameTooLong: 'That name is longer than 120 characters.'
  },
  huddle: {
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
  experts: {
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
  usage: {
    daily: 'Daily',
    weekly: 'Weekly',
    monthly: 'Monthly',
    dailySpend: 'Daily spend',
    weeklySpend: 'Weekly spend',
    monthlySpend: 'Monthly spend',
    keyLimit: 'Key credit limit',
    tokensPerMinute: 'Tokens / min',
    requestsPerMinute: 'Requests / min',
    inputPerMinute: 'Input tokens / min',
    outputPerMinute: 'Output tokens / min'
  },
  browser: {
    typing: 'Typing',
    clicking: 'Clicking',
    choosing: 'Choosing',
    scrolling: 'Scrolling',
    invalidUrl: (url: string | number | null | undefined) => `Invalid URL: ${url}`,
    submitting: 'Typing & submitting',
    clickingTarget: (target: string | number | null | undefined) => `Clicking "${target}"`,
    typingIn: (verb: string | number | null | undefined, target: string | number | null | undefined) => `${verb} in "${target}"`,
    blockedAddress: (host: string | number | null | undefined) =>
      `Blocked local/private address ${host}. Only a server that a job of this chat is listening with can be opened, at localhost: start it with the bash_start tool and listen: true.`,
    outsideFolders: (path: string) => `${path} is not a file in this chat's folders.`,
    refusedFile: (path: string) => `${path} may hold secrets or app data, so it is not opened in the browser.`,
    blockedRequests: (addresses: string) => `The browser blocked these requests of the page: ${addresses}`,
    blockedScheme: (scheme: string | number | null | undefined) => `Blocked scheme ${scheme} (only http/https)`
  },
  export: {
    chats: 'Chats',
    documents: 'Documents',
    readable: 'Readable copies',
    cancelled: 'Export cancelled.',
    readme: `This is an export from ${theme.brand.persona}.

data/        Your chats, documents, comments and settings of the app, one JSON Lines file per table. ${theme.brand.persona} reads these when you import.
attachments/ Files you attached to chats.
workspaces/  Files ${theme.brand.persona} made in its workspaces.
readable/    Chats and documents as plain Markdown, for reading. ${theme.brand.persona} ignores this folder on import.
memory.json  What ${theme.brand.persona} remembers about you.
manifest.json  What is in this file, with a checksum for each part.

API keys and other secrets are never included. To bring this data back, open Settings, then Data, then Import data.
`
  },
  transcript: {
    user: '## User',
    assistant: '## Assistant',
    attachment: (name: string) => `- Attachment: ${name}`,
    noResult: '_No result was recorded._',
    error: (message: string) => `

> Error: ${message}

`,
    usedTool: (name: string) => `

> Used tool \`${name}\`

`,
    reasoning: (thought: string) => `

<details>
<summary>Reasoning</summary>

${thought}

</details>

`,
    toolCall: (name: string, failed: boolean | undefined, input: string, output: string) =>
      `<details>\n<summary>Tool call: <code>${name}</code>${failed ? ' (failed)' : ''}</summary>\n\n**Input**\n\n${input}\n\n**Output**\n\n${output}\n\n</details>`
  }
};
