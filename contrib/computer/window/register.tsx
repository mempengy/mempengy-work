/** Computer use's way into the window: the banner, the access card, the live window card, the last view of a window, and the words on its calls. */
import { Monitor } from 'lucide-preact';
import { fillChatSlots, type WorkedView } from '../../../src/feature-api/renderer';
import { computerSession } from './state';
import { copy } from '../../../src/feature-api/shared';
import { copy as computerCopy } from '../copy';
import { ComputerAccessCard } from './ComputerAccessCard';
import { ComputerBanner } from './ComputerBanner';
import { ComputerCard } from './ComputerCard';
import { LastWindowCard } from './LastWindowCard';

/** The app's name from its bundle id ("com.apple.calculator" is "Calculator"). */
export const appNameOf = (bundleId: string) => {
  const name = (bundleId.split('.').pop() ?? bundleId).replace(/[_-]+/g, ' ').trim();

  return name.charAt(0).toUpperCase() + name.slice(1);
};

interface WindowDetail {
  windowId: number;
  bundleId: string;
}

const isComputerTool = (toolName: string) => toolName.startsWith('computer_');

/** The windows the agent worked in. */
const windowView: WorkedView = {
  owns: isComputerTool,
  workedIn(block) {
    const { window: windowId, app } = block.args;
    if (!isComputerTool(block.name) || typeof windowId !== 'number' || typeof app !== 'string') {
      return undefined;
    }

    return { key: `window:${windowId}`, detail: { windowId, bundleId: app } satisfies WindowDetail };
  },
  isLive: (threadId) => computerSession.value?.threadId === threadId,
  showsLive: (threadId) => computerSession.value?.threadId === threadId && !!computerSession.value.window,
  LastView({ threadId, target }) {
    const { windowId, bundleId } = target.detail as WindowDetail;

    return <LastWindowCard threadId={threadId} appName={appNameOf(bundleId)} windowId={windowId} image={target.image} />;
  }
};

/** What the agent wants to do in an app, in words ("open Calculator"). */
function wantsOf(toolName: string, args: Record<string, unknown>): string | undefined {
  if (toolName === 'computer_list') {
    return computerCopy.wants.seeApps;
  }

  if (!isComputerTool(toolName)) {
    return undefined;
  }

  const say: Record<string, (app: string) => string> = computerCopy.wants.app;

  return (say[toolName] ?? computerCopy.wants.app.other)(appNameOf(String(args.app ?? computerCopy.wants.anApp)));
}

export function registerComputer() {
  fillChatSlots({
    ChatStrip: ({ threadId }) => <ComputerBanner threadId={threadId} />,
    TranscriptTail: ComputerCard,
    holdsRoom: (threadId) => !!threadId && computerSession.value?.threadId === threadId && !!computerSession.value.window,
    approvalCards: { computer_request_access: ComputerAccessCard },
    approvalWarnings: [{ appliesTo: isComputerTool, badge: copy.chat.approval.outside, note: copy.chat.approval.otherApp }],
    toolIcons: { computer_: Monitor },
    workedViews: [windowView],
    wantsOf,
    approvalTitleOf: (toolName, args, personaName) => {
      const phrase = wantsOf(toolName, args);

      return phrase ? copy.chat.approval.appTitle(personaName, phrase) : undefined;
    }
  });
}
