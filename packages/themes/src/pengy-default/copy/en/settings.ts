import { theme } from '../../theme';
import { plural } from './plural';

export default {
  tabs: {
    // oxlint-disable-next-line id-denylist -- theme copy key
    data: {
      label: 'Data',
      blurb: (name: string | number | null | undefined) => `What ${name} keeps in this workspace, and how to start fresh.`
    },
    usage: {
      label: 'Usage',
      blurb: 'How many tokens you used each day, counted on this computer.'
    },
    groups: {
      models: 'Models',
      connections: 'Connections',
      system: 'System',
      personalize: 'Personalize',
      experimental: 'Experimental'
    },
    git: {
      label: 'Git',
      blurbCloud: 'Connect Git accounts for cloud code sessions and code review. Tokens stay encrypted on the server and are never exposed to containers.',
      blurbLocal: 'Connect GitHub and GitLab accounts for Code Review on this computer. Local code sessions use your system Git setup.'
    },
    models: {
      label: 'Models',
      blurb: (name: string | number | null | undefined) => `Choose which model ${name} uses by default.`
    },
    profile: {
      label: 'Profile',
      blurb: (name: string | number | null | undefined) => `Give ${name} a name and a voice, and tell it what to call you.`
    },
    advanced: {
      label: 'Advanced',
      blurb: (name: string | number | null | undefined) => `Safety, web search and how much ${name} can hold in mind.`
    },
    features: {
      label: 'Features',
      blurb: 'Try features that are still taking shape. Each one is off until you turn it on.'
    },
    providers: {
      label: 'Providers',
      blurb: 'Connect the services that supply models. Your keys stay private and encrypted.'
    },
    instructions: {
      label: 'Instructions',
      blurb: (name: string | number | null | undefined) => `Tell ${name} how you like to work. It follows this in every chat.`
    }
  },
  plugins: {
    title: 'Plugins',
    skills: {
      label: 'Skills',
      blurb: (name: string | number | null | undefined) => `Reusable instructions that ${name} can apply when a task matches.`
    },
    discover: {
      label: 'Discover',
      blurb: 'Find plugins from your marketplaces. Review what each one contains before installing.'
    },
    installed: {
      label: 'Installed',
      blurb: 'Manage plugin bundles and the skills and connectors they provide.'
    },
    connectors: {
      label: 'Connectors',
      blurb: (name: string | number | null | undefined) => `Connect tools and services for ${name} to use in your chats.`
    },
    loading: 'Loading plugins…',
    sections: 'Plugin sections',
    subtitle: 'Discover and manage skills, connectors, and plugin bundles.',
    install: 'Install',
    unavailable: 'Unavailable',
    installing: 'Installing…',
    market: {
      label: 'Marketplace',
      title: 'Marketplaces',
      add: 'Add a marketplace',
      remove: (name: string | number | null | undefined) => `Remove ${name}`,
      refresh: (name: string | number | null | undefined) => `Refresh ${name}`,
      fetching: 'Fetching the catalog…',
      addAnthropic: "Add Anthropic's marketplace",
      manage: 'Add or manage plugin catalogs.',
      empty: 'Add a marketplace to browse plugins',
      checkNew: 'Check for new plugins and versions',
      addOwn: 'Add your own',
      count: (marketplaces: string | number | null | undefined) => ` Marketplaces · ${marketplaces}`,
      example: 'owner/repository, or an https address ending in .json',
      row: (source: string | number | null | undefined, count: string | number | null | undefined, updated: string | number | null | undefined) =>
        `${source} · ${count} plugins · updated ${updated}`,
      emptyDetail:
        'A marketplace is a catalog of plugins kept on GitHub. Each plugin can bring skills and connectors; you see what is inside before anything is installed.'
    },
    remoteServer: 'remote server',
    use: (name: string | number | null | undefined) => `Use ${name}`,
    runsProgram: 'runs a program',
    search: 'Search plugins',
    noDescription: 'No description.',
    back: ' All plugins',
    noneInstalled: 'No plugins installed',
    isInstalled: ' Installed',
    website: 'Website ',
    uninstall: (name: string | number | null | undefined) => `Uninstall ${name}`,
    skillCount: (skills: string | number | null | undefined) => `Skills · ${skills}`,
    connectorCount: (connectors: string | number | null | undefined) => `Connectors · ${connectors}`,
    searchCount: (catalog: string | number | null | undefined) => `Search ${catalog} plugins`,
    updateTo: (version?: string) => `Update to v${version ?? 'latest'}`,
    browse: 'Browse plugins',
    unused: `Not used by ${theme.brand.shortName} yet`,
    skillTotal: (count: number) => plural(count, 'skill'),
    fetching: 'Fetching the plugin so you can see what is in it…',
    connectorTotal: (count: number) => plural(count, 'connector'),
    noneInstalledDetail: 'Plugins bundle reusable skills and connectors you can turn on or off together.',
    orphaned: (count: number) => `You have ${count} installed plugin${count === 1 ? '' : 's'}; their marketplace was removed.`,
    offNote: (name: string | number | null | undefined) =>
      `A plugin that is off keeps its files but gives ${name} no skills or connectors. Changes apply from your next message.`,
    programsWarning: (count: number) =>
      `This plugin starts ${count === 1 ? 'a program' : `${count} programs`} in your workspace when it is on, with your permissions. Only install plugins from people you trust. Tools it adds still ask before they run.`
  },
  dialog: {
    title: 'Settings',
    dismiss: 'Dismiss',
    escClose: 'Esc to close',
    close: 'Close settings',
    sections: 'Settings sections'
  },
  advanced: {
    computers: {
      title: 'Your computers',
      detail:
        'Run your folders and commands on a computer of your own instead of on this server. The computer connects out to the server; nothing connects in to it.',
      connected: 'Connected',
      offline: 'Not connected',
      remove: 'Remove',
      add: 'Add a computer',
      namePlaceholder: 'A name for the computer, such as Work laptop',
      runThis: 'Run this on the computer, in a terminal:',
      shownOnce: 'The code in this command works once, for 15 minutes. If it runs out, add the computer again.',
      done: 'Done'
    },
    git: {
      title: 'Git accounts',
      detail: 'Connect Git accounts for cloud code sessions and code review. Tokens stay encrypted on the server and are never exposed to containers.',
      connectedAccounts: 'Connected accounts',
      addConnection: 'Add connection',
      connectAnother: 'Connect a provider',
      host: 'Git host',
      hostPlaceholder: 'github.com',
      gitlabHostPlaceholder: 'gitlab.com or gitlab.company.com',
      clientIdPlaceholder: 'Application ID',
      label: 'Account name',
      labelPlaceholder: 'Work GitHub',
      path: 'Limit to org or repo (optional)',
      pathPlaceholder: 'acme or acme/app',
      allRepos: 'All repositories',
      kind: { github: 'GitHub', gitlab: 'GitLab', password: 'Other Git host' },
      authMethod: { oauth: 'OAuth', pat: 'Token', password: 'Password' },
      methodChoice: { oauth: 'Browser sign-in', pat: 'Access token', clientId: 'Use custom OAuth app' },
      username: 'Username',
      secret: { github: 'Personal access token', gitlab: 'Personal access token', password: 'Password or access token' },
      secretPlaceholder: { github: 'github_pat_…', gitlab: 'glpat-…', password: 'Password or token' },
      createTokenLink: 'Generate token',
      tokenHint: {
        github: 'Needs Contents (Read & Write), plus Pull Requests for Code Review.',
        gitlab: 'Needs api (or read_repository + write_repository) and read_user scopes.',
        password: 'Used over HTTPS with your username.'
      },
      oauthIntro: {
        github: 'Sign in with GitHub in your browser to enable cloud Git operations and pull request review.',
        gitlab: 'Sign in with GitLab in your browser to enable cloud Git operations and merge request review.'
      },
      whatThisConnects: 'What this connects',
      permissions: {
        cloudGit: 'Clone, fetch, and push repositories in cloud sessions',
        review: 'Browse repositories and review pull requests',
        serverOnly: 'Tokens stay encrypted on the server, never in containers'
      },
      encryptedOnServer: 'Encrypted on server',
      useCustomOAuthApp: 'Use custom OAuth app',
      useAutomaticOAuth: 'Use automatic OAuth',
      continueBrowser: 'Continue in browser',
      continueWith: (kind: 'github' | 'gitlab') => (kind === 'github' ? 'Continue with GitHub' : 'Continue with GitLab'),
      waitingBrowser: 'Waiting for browser approval…',
      enterCode: 'Enter this code in your browser',
      copyCode: 'Copy code',
      copied: 'Copied',
      openBrowser: 'Open browser',
      clientIdLabel: 'OAuth Application ID',
      clientIdHint: 'Register an OAuth application on your GitLab server with the redirect URI below and paste its Application ID.',
      redirectUriLabel: 'Redirect URI',
      copyUrl: 'Copy',
      verifyAndSave: 'Verify & save',
      saveChanges: 'Save changes',
      testConnection: 'Test connection',
      verifiedAs: (account?: string) => (account ? `Verified as ${account}` : 'Connection verified'),
      reconnect: 'Reconnect',
      reconnectRequired: 'Reconnect required',
      connected: 'Connected',
      manage: 'Manage',
      disconnect: 'Disconnect',
      disconnectConfirm: 'Disconnect this Git account? Cloud sessions and Code Review will stop using it.',
      add: 'Save credential',
      remove: 'Remove',
      forPaths: (prefix: string) => `${prefix}/*`,
      needsSignIn: 'The host refused this credential (401). Reconnect to resume.',
      askFirst: 'Ask before a cloud chat uses this account',
      askFirstDetail: 'When off, cloud chats can clone, fetch, and push without asking first.',
      approvalOffByAdmin: 'Your administrator lets chats use credentials without asking.',
      onlyHosts: (hosts: string) => `Allowed hosts: ${hosts}`,
      pushPrefix: (prefix: string) => `Push branch prefix: ${prefix}`,
      policyHeading: 'Organization Git policy',
      recent: 'Recent proxy activity',
      noUses: 'Nothing has used a credential yet.',
      outcome: {
        sent: 'Signed in',
        anonymous: 'Sent without a credential',
        'needs-approval': 'Waiting for your yes',
        'rate-limited': 'Slowed down',
        rejected: 'Refused by the host',
        failed: 'Could not reach the host'
      } as Record<string, string>,
      none: 'No Git accounts connected yet.',
      providerBlurb: {
        github: 'OAuth or token',
        gitlab: 'gitlab.com or self-hosted',
        password: 'Bitbucket, Gitea, HTTPS'
      },
      modalTitle: (kind: 'github' | 'gitlab' | 'password', isReconnect: boolean, isLocked?: boolean) =>
        isReconnect
          ? kind === 'github'
            ? 'Reconnect GitHub'
            : kind === 'gitlab'
              ? 'Reconnect GitLab'
              : 'Update Git credential'
          : isLocked
            ? kind === 'github'
              ? 'Connect GitHub'
              : kind === 'gitlab'
                ? 'Connect GitLab'
                : 'Connect Git server'
            : 'Connect Git account',
      modalDescription: 'Used for cloud code sessions and code review.',
      scopeDisclosure: 'Scope & approval options'
    },
    cli: {
      title: 'Command line',
      detail: (name: string) => `Type mempengy in a terminal to open a folder in ${name}, in Code mode.`,
      install: 'Install command',
      replace: 'Replace',
      remove: 'Remove',
      installed: (path: string) => `Installed at ${path}`,
      missing: 'Not installed. macOS may ask for your password.',
      elsewhere: (path: string) => `${path} points somewhere else.`,
      blocked: (path: string) => `A file is already at ${path}. Move it to install the command.`,
      unavailable: 'Move the app to your Applications folder and open it from there to install the command.'
    },
    context: {
      custom: 'Custom',
      automatic: 'Automatic',
      title: 'Context window',
      customLimit: 'Custom token limit',
      for: 'For ',
      chooseModel: 'Choose a model first.',
      automaticDetected: (detectedCtx: string | number | null | undefined) => `Automatic (${detectedCtx})`,
      detail: (name: string | number | null | undefined) =>
        `When a chat gets long, ${name} sums up the older messages to make room. Leave this on automatic unless a model reports the wrong size (minimum 16,000).`
    },
    sandbox: {
      title: 'Command sandbox',
      enable: 'Enable command sandbox',
      noEngine: 'No sandbox engine is available. Commands will fail unless you turn this off or allow them unsandboxed. On Linux, install bubblewrap (bwrap).',
      limited: `Writes are limited to the workspace and temp folder; credentials and ${theme.brand.shortName} secrets are hidden.`,
      detail: (available: boolean) =>
        `Keeps commands inside this chat's workspace. Your passwords and personal files stay out of reach.${available ? '' : ' Not available on this platform.'}`
    },
    network: {
      title: 'Allow network access',
      detail: 'Off by default. When off, commands that need the internet ask for your permission once.'
    },
    registries: {
      title: 'Allow package registries',
      notNeeded: 'Not needed while network access is allowed.',
      detail: 'With network access off, installs can still reach npm, PyPI, Maven, Gradle, Go, Cargo and RubyGems, and nothing else.'
    }
  },
  connectors: {
    auth: {
      none: 'None',
      token: 'Token',
      headers: 'Custom headers',
      tokenOrHeaders: 'Token or headers',
      client: 'Client ID & secret',
      clientCredentials: 'Client credentials',
      tokenDetail: 'A personal access token or API key.',
      noneDetail: 'The server is open, or you will add headers yourself.',
      headersDetail: 'Any other header the server expects, such as X-API-Key.',
      clientDetail: 'For service accounts: no browser, the app signs in as itself.',
      oauthDetail: 'Sign in with your account in the browser. Most hosted servers use this.'
    },
    rows: {
      name: 'Name',
      valuePlaceholder: 'value',
      value: 'Value',
      remove: 'Remove row',
      add: ' Add another'
    },
    form: {
      name: 'Name',
      scope: 'Scope',
      nameExample: 'github',
      clientId: 'Client ID',
      auth: 'Authentication',
      clientSecret: 'Client secret',
      addConnector: 'Add connector',
      target: 'Command or URL',
      ifAny: '(if it has one)',
      addAndSignIn: 'Add and sign in',
      authServer: 'Authorization server',
      envHint: '(optional, e.g. API keys)',
      targetExample: 'npx -y @org/server or https://…/mcp',
      env: 'Environment variables ',
      ownClient: ' Advanced: use my own client',
      authServerHint: 'Naming the authorization server makes sure the secret is only ever sent there.',
      ownClientHint: `Only needed if the server does not register apps automatically. Register ${theme.brand.shortName} there with the redirect address `,
      secretsNote: (isUrl: string | number | null | undefined) => `${isUrl}Other secrets are kept in a private file and never shown again.`
    },
    status: {
      needsSignIn: 'Sign-in needed',
      failed: 'Could not connect',
      waiting: 'Waiting for you to sign in in your browser…',
      connected: (count: number, label?: string) => `Connected · ${count} tool${count === 1 ? '' : 's'}${label ? ` · ${label}` : ''}`
    },
    empty: 'No connectors yet',
    fromPlugin: (plugin: string | number | null | undefined) => `Plugin: ${plugin}`,
    remove: (name: string | number | null | undefined) => `Remove ${name}`,
    manageInPlugins: 'Manage it in Plugins',
    tools: ' Tools',
    reconnectAll: ' Reconnect all',
    connectingAll: 'Connecting to your servers…',
    add: ' Add a connector',
    signIn: ' Sign in',
    signOut: ' Sign out',
    secretsSet: (join: string | number | null | undefined) => `Secrets set: ${join} (values hidden)`,
    card: {
      needsSignIn: (name: string) => `${name} needs you to sign in`,
      ready: (name: string, count: number) => `${name} is connected with ${count} ${count === 1 ? 'tool' : 'tools'}`,
      fromNext: 'Its tools are there from your next message.',
      failed: (name: string) => `${name} could not connect`,
      needsKey: 'If it needs a key or token, remove it in Connectors and add it again with the key.',
      open: 'Open Connectors'
    },
    signInHint: 'This server needs you to sign in. A browser window opens; come back here when you are done.',
    emptyDetail: (name: string | number | null | undefined) =>
      `Connectors give ${name} new tools, like search, databases or other apps. Each one asks before it runs.`
  },
  // oxlint-disable-next-line id-denylist -- theme copy key
  data: {
    clear: {
      stays: 'Stays',
      featureSettings: 'What features keep in their settings',
      section: 'Clear data',
      usageStats: 'Usage stats',
      clearing: 'Clearing…',
      deleted: 'Gets deleted',
      everyChat: 'Every chat',
      type: 'Type ',
      action: 'Clear all data',
      title: 'Clear all data?',
      toConfirm: ' to confirm',
      settings: 'Settings and API keys',
      artifacts: 'Artifacts and comments',
      copyFirst: 'Want a copy first?',
      folders: 'Folders you linked',
      sectionDetail: 'Start over without reinstalling.',
      open: 'Clear data…',
      typeConfirm: (CONFIRM_WORD: string | number | null | undefined) => `Type "${CONFIRM_WORD}" to confirm.`,
      unavailable: 'Available when the export or import finishes.',
      chats: (what: string | number | null | undefined) => `${what} and their history`,
      warning: (name: string | number | null | undefined) => `This can't be undone. ${name} will restart with a clean slate.`,
      files: (name: string | number | null | undefined, size: string | number | null | undefined) => `Files in ${name}'s workspaces${size}`,
      explain: (name: string | number | null | undefined) =>
        `Deletes every chat and project, plus the files ${name} made in its workspaces. Your settings and API keys stay. This can't be undone.`
    },
    reset: {
      action: 'Reset app',
      title: 'Reset the app?',
      open: 'Reset…',
      resetting: 'Resetting…',
      explain: 'Deletes everything, including settings and API keys, and starts as a new install.',
      warning: (name: string | number | null | undefined) => `This can't be undone. ${name} will restart as a new install.`,
      chats: 'Chats, projects, artifacts and usage stats',
      settings: 'Settings, API keys and connectors',
      extras: 'Skills, plugins and what features keep',
      files: (name: string | number | null | undefined) => `Files in ${name}'s workspaces`,
      folders: 'Folders you linked are not touched.'
    },
    import: {
      action: 'Import',
      title: 'Import this export?',
      alreadyHere: (existingChats: string | number | null | undefined) => `, ${existingChats} already here`,
      documents: (documents: number, projects: number) => `${plural(documents, 'document')} and ${plural(projects, 'project')}`,
      files: (attachments: number, files: number) => `${plural(attachments, 'attachment')} and ${plural(files, 'workspace file')}`,
      from: (file: string | number | null | undefined, date: string | number | null | undefined, app: string | number | null | undefined) =>
        `${file}, made ${date} with ${theme.brand.persona} ${app}.`,
      summary: (fresh: number, name: string) =>
        `${fresh > 0 ? `${plural(fresh, 'chat')} will be added.` : 'Everything in this file is already here, so nothing will be added.'} Nothing you have now is deleted or changed. ${name} restarts when it finishes.`,
      chats: (count: number) => plural(count, 'chat')
    },
    backup: {
      export: 'Export…',
      import: 'Import data',
      exported: 'Export saved',
      imported: 'Import finished',
      title: 'Back up and restore',
      restarting: (message: string | number | null | undefined) => `${message} Restarting…`,
      importDetail: 'Adds the chats, documents, and files from an export. Nothing you have now is replaced.',
      detail: 'Keep a copy of everything in one file, or bring a copy back. API keys are never included.',
      exportDetail: 'Saves your chats, documents, projects, and workspace files to one zip you can import later.'
    },
    exportAll: 'Export all data',
    progress: {
      exportLabel: 'Export progress',
      importLabel: 'Import progress',
      checkingFile: 'Checking your file…',
      importing: 'Importing your data…',
      exporting: 'Exporting your data…',
      underMinute: 'Less than a minute left',
      finishing: 'Packing and checking the file',
      minutes: (minutes: number) => `About ${minutes} min left`,
      bytes: (done: string | number | null | undefined, total: string | number | null | undefined) => `${done} of ${total}`,
      counted: (done: string | number | null | undefined, total: string | number | null | undefined) => `: ${done} of ${total}`
    },
    workspaceFiles: 'Workspace files',
    chats: 'Chats and history',
    chatCount: (chats: string | number | null | undefined) => `${chats} chats`,
    storage: 'Your storage on this server',
    storageOf: (quota: string | number | null | undefined) => `of ${quota}`,
    maxUpload: (size: string | number | null | undefined) => `Largest file: ${size}`,
    local: 'Stored on this computer. Nothing is sent anywhere.'
  },
  features: {
    enable: (title: string | number | null | undefined) => `Enable ${title}`,
    warning: 'These features are experimental. They may change, behave unexpectedly, or go away. They stay off until you turn them on.'
  },
  instructions: {
    global: 'For every chat',
    noFile: 'No AGENTS.md yet',
    globalLabel: 'Instructions for every chat',
    folderLabel: 'Instructions for this folder',
    forFolder: (folder: string | number | null | undefined) => `For ${folder}`,
    priority: 'Your current request always comes first. Changes apply from your next message.',
    globalDetail: 'Your role, tone, and anything you would otherwise repeat. Applies in every folder.',
    rulesBefore: 'Rules for this project, such as conventions or how to run things. Saved as ',
    rulesAfter: ' in the folder, so it travels with the project and other tools can read it too.',
    folderExample: 'Use TypeScript strict mode.\nRun npm test before saying a change is done.\nNever edit files under /generated.',
    linkFolder: 'Link a folder to edit its AGENTS.md here. Projects without a folder keep their instructions in Project settings.',
    globalExample:
      'I am a product manager. Keep answers short and lead with the conclusion.\nUse plain language, no jargon.\nAsk before sending anything outside this workspace.'
  },
  models: {
    defaultOption: 'Default',
    all: 'All models',
    quick: {
      title: 'Quick tasks',
      fallback: 'Chat titles and summaries use the chat model.',
      detail: "Used for chat titles. Also for summaries, when its context window is at least as large as the chat model's."
    },
    none: 'No models yet',
    default: 'Default model',
    helpers: 'Helper models',
    research: {
      title: 'Web research',
      fallback: 'The researcher uses the chat model.',
      detail: 'Used by the researcher that reads web pages.'
    },
    explore: {
      title: 'Code reading and review',
      detail: 'Used by the explorer and reviewer in Code chats.',
      fallback: 'The explorer and reviewer use the chat model. Pick a smaller one to save cost.'
    },
    goProviders: 'Go to Providers',
    noneDetail: 'Connect a provider and its models appear here.',
    defaultDetail: 'Used for Work and Code chats. The picker in the chat box can switch it any time.',
    helpersDetail: "A smaller, cheaper model is usually enough for these. Helpers run at the model's default setting.",
    refreshNote: `${theme.brand.shortName} asks each provider for its models on every launch, so this list always matches what your keys can use.`
  },
  profile: {
    persona: 'Persona',
    about: 'About me',
    yourName: 'Your name',
    tone: 'Tone of voice',
    personaName: 'Persona name',
    tones: {
      warm: 'Warm and concise',
      direct: 'Direct, no filler',
      formal: 'Formal and precise',
      playful: 'Playful, light humour'
    },
    callYou: 'What should it call you?',
    setupAgain: 'Run setup again',
    saveFirst: 'Save or discard your changes first',
    toneExample: 'Warm and concise, with the occasional light joke.',
    setupDetail: 'Update your name or connect another model. Your chats and keys stay put.',
    toneNote: 'The tone shapes chat replies, not documents or code. Changes apply from your next message.'
  },
  providers: {
    oauth: 'OAuth',
    local: 'Local',
    method: {
      key: 'API key',
      server: 'Server URL',
      browser: 'Browser sign-in'
    },
    manage: 'Manage',
    connected: 'Connected',
    available: 'Available',
    baseUrl: 'Base URL',
    reconnect: 'Reconnect',
    notConnected: 'Not connected',
    name: 'Provider name',
    custom: 'Custom providers',
    code: 'Verification code',
    remove: (name: string | number | null | undefined) => `Remove ${name}`,
    keyFor: (label: string | number | null | undefined) => `${label} API key`,
    address: (label: string | number | null | undefined) => `${label} address`,
    add: ' Add provider…',
    to: (providerLabel: string | number | null | undefined) => ` to ${providerLabel}`,
    noModels: 'No models loaded yet',
    disconnect: (label: string | number | null | undefined) => `Disconnect ${label}`,
    nameExample: 'Name, e.g. Work gateway',
    orVisit: 'Or visit ',
    keyHint: (hint: string | number | null | undefined) => `API key (${hint})`,
    models: (count: number) => plural(count, 'model'),
    expired: 'Sign-in expired · Reconnect required',
    waiting: 'Waiting for approval in your browser…',
    openBrowser: 'Open browser',
    enterCode: ' and enter the code above.',
    completeTab: 'Complete sign-in in the opened browser tab.',
    approve: 'Approve access in your browser to connect.',
    signInTo: (provider?: string) => `Sign in${provider ? ` to ${provider}` : ''}`,
    noStorage: 'Secure storage is unavailable, so credentials cannot be saved.',
    keychain: "Credentials are stored encrypted and can't be shown again.",
    customNote: `Any service that speaks the OpenAI API: point ${theme.brand.shortName} at its base URL (ending in /v1) and give it a key. Its model list is loaded from the service.`
  },
  skills: {
    yours: 'Yours',
    github: {
      add: 'Add skill',
      source: 'From GitHub',
      folder: 'Skill folder',
      reviewAction: 'Review skill',
      repository: 'GitHub repository',
      ref: 'Branch, tag or commit',
      title: 'Import skill from GitHub',
      installed: 'installed from a repository',
      reviewHint: 'Review the skill before adding it.',
      intro: 'Import a skill directly from a public GitHub repository. The repository does not need to be a plugin marketplace.',
      summary: (repo: string, path: string | undefined, ref: string | undefined, files: number) =>
        `${repo}${path ? `/${path}` : ''}${ref ? ` · ${ref}` : ''} · ${files} file${files === 1 ? '' : 's'}`,
      repositoryExample: 'owner/repository or https://github.com/owner/repository'
    },
    newSkillTitle: 'New skill',
    empty: 'No skills yet',
    plugins: 'From plugins',
    builtIn: 'Built in',
    builtInHint: 'comes with the app',
    use: (name: string | number | null | undefined) => `Use ${name}`,
    loading: 'Loading skills…',
    create: {
      where: 'Where to keep it',
      what: 'What should it do?',
      everywhere: 'For me, everywhere',
      whatHint: '(steps, rules, examples)',
      when: (name: string | number | null | undefined) => `When should ${name} use it?`,
      action: 'Create skill',
      intro: 'Create reusable instructions for a kind of task.',
      whenExample: 'Use when the user asks for a weekly status report',
      onlyIn: (thisFolder: string | number | null | undefined) => `Only in ${thisFolder}`,
      openProject: 'Open a project folder to save a skill just for that project.',
      whatExample: '# Weekly report\n\n1. Start with wins.\n2. Then risks and blockers.\n3. End with next steps.'
    },
    delete: (name: string | number | null | undefined) => `Delete ${name}`,
    new: ' New skill',
    importFolder: ' Import folder…',
    travels: 'travels with the project',
    anywhere: 'available in every folder',
    openFolder: ' Open skills folder',
    review: (name: string | number | null | undefined) => `Review ${name}`,
    importGithub: ' Import skill from GitHub',
    pluginsHint: 'turn a whole plugin off in Plugins',
    in: (thisFolder: string | number | null | undefined) => `In ${thisFolder}`,
    offNote: (name: string | number | null | undefined) =>
      `Skills you turn off stay installed but are hidden from ${name}. Changes apply from your next message.`,
    emptyDetail: (name: string | number | null | undefined) =>
      `A skill is a short how-to for one kind of job, like writing a report your way. ${name} reads the full text only when a task needs it.`
  },
  usage: {
    day: 'Day',
    total: 'Total',
    input: 'Input',
    range: 'Range',
    model: 'Model',
    cached: 'Cached',
    output: 'Output',
    byModel: 'By model',
    notReported: 'not reported',
    perDay: 'Tokens per day',
    days: (retentionDays: string | number | null | undefined) => `${retentionDays} days`,
    daily: 'Daily numbers',
    totalFor: (days: string | number | null | undefined) => `tokens in the last ${days} days`,
    empty: 'No token usage in this range. Counting starts with your next message.',
    unreported: (unreported: string | number | null | undefined, calls: string | number | null | undefined) =>
      `${unreported} of ${calls} model calls came back without token counts, so the real total is higher.`
  }
};
