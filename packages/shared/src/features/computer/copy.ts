import { featureCopy, theme } from '../../feature-api/shared';

/** The words of computer use: its tools in the chat, what the agent says it wants to do, the access card and the banner. */
export const copy = featureCopy('computer', {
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
  access: {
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
  banner: {
    inUse: (name: string) => `${name} is using your computer`,
    inUseFromCloud: (cloudName: string) => `${cloudName} is using your computer`,
    stop: 'Stop',
    showApp: 'Show the app window',
    preview: (app: string) => `The ${app} window`,
    notOnScreen: 'Minimized or hidden'
  },
  wants: {
    seeApps: 'see which apps and windows are open',
    anApp: 'an app',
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
  settings: {
    allowed: 'Allowed.',
    accessibility: 'Accessibility',
    rules: 'What is allowed',
    permissions: 'macOS permissions',
    screen: 'Screen Recording',
    enable: 'Let chats use other apps',
    modes: { ask: 'Ask first', always: 'Always allow', never: 'Never' },
    macOnly: 'Only available on a Mac.',
    accessibilityDetail: 'To click and type in other apps.',
    screenDetail: 'To see the windows of other apps.',
    openSystem: 'Open System Settings',
    ruleStop: 'Apps stay in the background. To stop, use Stop or press ⌃⌥⌘⎋.',
    ruleImages: 'Needs a model that can see images. Plan mode can look, but changes nothing.',
    ruleAsk:
      'With Ask first, a chat shows a card before it uses your apps, in every permission mode. Allow it for that turn, for the chat, or always. Once allowed, it can use your apps, but a high-risk app still asks.',
    permissionsHint: `Turn these on in System Settings. Restart ${theme.brand.shortName} if a change does not show.`,
    detail: (name: string | number | null | undefined) =>
      `${name} can see and control the windows of other apps once you allow it. This is outside the command sandbox, and screenshots of those windows are sent to your model provider.`,
    ruleHighRisk: `Terminals, code editors, browsers, password managers, System Settings and other AI agents are high-risk. Each one asks first, even with Always allow, and only for that turn or that chat. ${theme.brand.shortName} itself is always refused. The list cannot cover every app, so read what you are asked to allow.`
  },
  appTitle: (name: string, action: string) => `Let ${name} ${action}?`,
  otherApp: (name: string) => `This is another app on your Mac. What ${name} sees of it is sent to your model provider.`,
  outside: 'Outside the sandbox',
  lastView: 'Last view',
  settingsTab: {
    label: 'Computer use',
    blurb: (name: string | number | null | undefined) => `Let ${name} work in other apps on this Mac.`
  },
  cloudBridge: {
    label: 'Computer use',
    description: 'Let cloud chats see and control apps on this Mac while Desktop is connected (still asks for approval).',
    enableForCloud: (cloudName: string) => `Allow ${cloudName} to use this Mac`
  }
});
