import { featureCopy } from '../../src/feature-api/shared';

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
  }
});
