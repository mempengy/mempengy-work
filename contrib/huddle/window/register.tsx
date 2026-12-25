/** The huddle's one way into the window: it fills the chat's slots. Its tabs are listed with the other tabs of the right pane. */
import { Users } from 'lucide-preact';
import { copy } from '../../../src/themes/active';
import { fillChatSlots } from '../../../src/renderer/src/chat-slots';
import { focusedNewChat, activeId } from '../../../src/renderer/src/state';
import { loadFocus, loadHuddle } from './api';
import { BudgetCard, isBudgetCardShown } from './components/BudgetCard';
import { FocusChip } from './components/FocusChip';
import { Hats } from './components/Hats';
import { HuddleLimits } from './components/HuddleLimits';
import { HuddleStrip } from './components/HuddleStrip';
import { HuddleSuggestion } from './components/HuddleSuggestion';
import { HuddleToggle } from './components/HuddleToggle';
import { isQuestionCardShown, QuestionCard } from './components/QuestionCard';
import { MentionText } from './components/MentionText';
import { ReplyingLine } from './components/ReplyingLine';
import { drawHuddleRow, ModeratorFrame } from './components/transcript-rows';
import { awaitedExperts, onEvent, onMoment, onStop } from './events';
import { findMemberName, isHuddleLive, lookNamed, lookOf, profileNamed, profileOf } from './members';
import { canStartHuddle, hasHuddleMode, toggleHuddle } from './mode';
import { findReplyQuotes } from './reply-quotes';
import { createRowMarker, huddleRowHeight } from './rows';
import { HUDDLE_TOOL_SLOTS } from './tool-words';
import { isHuddleEnabled, loadHuddleSettings, updateHuddleSettings } from './settings';
import { hatList, huddleOf, loadHats, memberNames, replyingOf } from './state';
import { useMentionList } from './use-mention-list';
import { huddleClient } from './client';
import { EXPERTS_TAB } from './tab-kinds';

/** A member says for itself; an expert asked outside a huddle is in the list of those the user waits for. */
function activityOf(threadId: string, name: string) {
  const member = huddleOf(threadId)?.members.find((other) => other.name === name && other.status !== 'removed');
  if (member?.status === 'queued') {
    return 'queued';
  }

  return member?.status === 'running' || replyingOf(threadId).includes(name) ? 'replying' : undefined;
}

/** What waits for the user in a huddle. A used-up budget comes first: nothing goes on until it is settled. */
const HuddleCard = ({ threadId }: { threadId: string | null }) => (isBudgetCardShown(threadId) ? <BudgetCard /> : <QuestionCard />);

export function registerHuddle() {
  void loadHuddleSettings();
  fillChatSlots({
    isLive: (threadId) => isHuddleLive(threadId),
    onMoment,
    onEvent,
    onStop,
    awaited: awaitedExperts,
    onRewound: (threadId) => void loadHuddle(threadId), // who the chat is replying to goes back as it was
    onSubmitted: (threadId) => void loadFocus(threadId), // the message may have changed who the user is talking to
    agents: {
      isEnabled: isHuddleEnabled,
      nameOf: (memberId) => findMemberName(memberId),
      lookOf,
      lookNamed,
      profileOf,
      profileNamed,
      claims: (threadId) => huddleOf(threadId)?.claims ?? [],
      release: ({ artifactId, part, actor, blockId }) => {
        const threadId = activeId.value;
        if (threadId) {
          void huddleClient.release(threadId, { artifactId, part, actor, blockId });
        }
      },
      allNames: () => [...new Set([...Object.values(memberNames.value), ...hatList.value.map((hat) => hat.name)])],
      loadNames: loadHats,
      activityOf
    },
    transcript: {
      createMarker: createRowMarker,
      rowHeight: huddleRowHeight,
      findReplyQuotes,
      drawRow: drawHuddleRow,
      TextFrame: ModeratorFrame,
      UserText: MentionText
    },
    approvalCards: { huddle_start: HuddleSuggestion, huddle_add: HuddleSuggestion },
    ChatStrip: HuddleStrip,
    composerCard: { isShown: (threadId) => isBudgetCardShown(threadId) || isQuestionCardShown(threadId), Component: HuddleCard },
    ComposerNote: ReplyingLine,
    ComposerChip: FocusChip,
    useMentions: useMentionList,
    mode: { command: '/huddle', isOffered: canStartHuddle, toggle: toggleHuddle, Toggle: HuddleToggle },
    paneTab: { kind: EXPERTS_TAB, isOffered: (thread, mode) => hasHuddleMode(thread?.mode ?? mode ?? focusedNewChat().mode) },
    settings: {
      id: 'huddle',
      label: copy.settings.tabs.huddle.label,
      blurb: copy.settings.tabs.huddle.blurb,
      icon: Users,
      isShown: isHuddleEnabled,
      Component: () => <Hats header={<HuddleLimits />} />
    },
    ...HUDDLE_TOOL_SLOTS,
    experimental: {
      icon: Users,
      title: copy.settings.features.huddle,
      body: (name) => copy.settings.features.huddleDetail(name),
      isEnabled: isHuddleEnabled,
      setEnabled: (isEnabled) => void updateHuddleSettings({ isEnabled })
    }
  });
}
