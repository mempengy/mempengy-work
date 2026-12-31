import { featureCopy } from '../../feature-api/shared';

/** The words the browser's tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('browser', {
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
  newTab: 'New tab',
  chatCard: {
    openTab: 'Open the tab',
    preview: (title: string) => `The page ${title}`,
    takenOver: 'You have this tab'
  },
  area: {
    ask: (name: string | number | null | undefined) => `Ask ${name}`,
    failed: 'Could not cut out that area.',
    example: 'e.g. What does this mean? or Why does this look broken?',
    hint: 'Drag to select an area. Esc to cancel.'
  },
  pane: {
    reload: 'Reload',
    cancelSelection: 'Cancel selection',
    takeOver: 'Take over this tab',
    handBack: 'Hand back to the agent',
    address: 'Search or enter address',
    noImages: "This model can't read images",
    askArea: 'Ask about an area of the page',
    stopAgent: 'Stop the agent using this tab',
    noPage: 'There is no page to capture yet.',
    captureFailed: 'Could not capture browser preview',
    shownElsewhere: 'This page is showing in the other pane.',
    showHere: 'Show it here',
    liveView: 'Live view',
    liveViewNote: 'View only. Click Take over to interact.',
    liveControl: "You're in control",
    liveControlNote: 'Streamed from your cloud browser. Clicks and typing may feel slightly delayed.',
    browserTarget: 'Browser location',
    cloudBrowser: 'Cloud',
    localBrowser: 'Local',
    cloudBrowserTip: 'Use the cloud container browser for this chat',
    localBrowserTip: 'Use this computer’s native browser for this chat'
  },
  system: {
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
  groupLabel: (count: string | number | null | undefined) => `Used the browser ${count}×`,
  lastView: 'Last view',
  tabShort: 'Browser',
  cloudBridge: {
    label: 'Local browser',
    description: 'Allow cloud chats to switch to this computer’s native browser (uses your local sessions and network).'
  }
});
