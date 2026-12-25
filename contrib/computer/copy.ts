import { featureCopy } from '../../src/feature-api/shared';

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
  }
});
