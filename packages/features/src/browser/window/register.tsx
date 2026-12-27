/** The browser's way into the chat: the live card of the page the agent works in, its last view, and the icon of its tools. */
import { Globe } from 'lucide-preact';
import { fillChatSlots, type WorkedView } from '@mempengy/feature-api/renderer';
import { tabOf } from '@mempengy/shared/features/browser/common/tag';

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { BrowserCard, LastTabCard } from './BrowserCard';
import { workingTabs } from './state';

interface TabDetail {
  tabId: string;
}

const isBrowserTool = (toolName: string) => toolName.startsWith('browser_');

/** The pages the agent worked in. */
const pageView: WorkedView = {
  owns: isBrowserTool,
  workedIn(block) {
    const tabId = isBrowserTool(block.name) ? tabOf(block.output) : undefined;

    return tabId ? { key: `tab:${tabId}`, detail: { tabId } satisfies TabDetail } : undefined;
  },
  isLive: (threadId, target) => workingTabs.value[threadId] === (target.detail as TabDetail).tabId,
  showsLive: (threadId) => !!workingTabs.value[threadId],
  LastView: ({ threadId, target }) => <LastTabCard threadId={threadId} tabId={(target.detail as TabDetail).tabId} image={target.image} />
};

export function registerBrowser() {
  fillChatSlots({
    TranscriptTail: BrowserCard,
    holdsRoom: (threadId) => !!threadId && !!workingTabs.value[threadId],
    toolIcons: { browser_: Globe },
    toolGroups: [{ prefix: 'browser_', label: browserCopy.groupLabel, includesFailed: true }],
    workedViews: [pageView]
  });
}
