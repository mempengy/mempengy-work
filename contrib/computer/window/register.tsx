/** Computer use's way into the window: the banner, the access card, the live window card and the warning on its approvals. */
import { fillChatSlots } from '../../../src/renderer/src/chat-slots';
import { computerSession } from '../../../src/renderer/src/state/computer';
import { copy } from '../../../src/themes/active';
import { ComputerAccessCard } from './ComputerAccessCard';
import { ComputerBanner } from './ComputerBanner';
import { ComputerCard } from './ComputerCard';

export function registerComputer() {
  fillChatSlots({
    ChatStrip: ({ threadId }) => <ComputerBanner threadId={threadId} />,
    TranscriptTail: ComputerCard,
    holdsRoom: (threadId) => !!threadId && computerSession.value?.threadId === threadId && !!computerSession.value.window,
    approvalCards: { computer_request_access: ComputerAccessCard },
    approvalWarnings: [{ appliesTo: (toolName) => toolName.startsWith('computer_'), badge: copy.chat.approval.outside, note: copy.chat.approval.otherApp }]
  });
}
