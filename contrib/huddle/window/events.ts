import type { AgentEvent } from '../../../src/shared/events';
import { huddleEventOf } from '../common/events';
import type { HuddleInfo } from '../common/types';
import { copy } from '../../../src/themes/active';
import { setPane } from '../../../src/renderer/src/layout';
import { refreshThreads } from '../../../src/renderer/src/state';
import { openTab } from '../../../src/renderer/src/tabs';
import { loadMemberNames } from './api';
import { huddleOf, replyingOf, setHuddle, setReplying } from './state';
import { huddleClient } from './client';
import { EXPERTS_TAB } from './tab-kinds';

/** The roster changed. */
function onHuddleState(threadId: string, huddleState: HuddleInfo | null) {
  setHuddle(threadId, huddleState);
  void refreshThreads(); // starting a huddle turns huddle mode off
  void loadMemberNames(threadId);
}

export function onMoment(threadId: string, saying: AgentEvent) {
  const event = huddleEventOf(saying);
  if (event?.type === 'huddle_state') {
    onHuddleState(threadId, event.huddle);
  } else if (event?.type === 'huddle_replying') {
    setReplying(threadId, event.names);
  }
}

/** A huddle just started: its experts open in the right pane, so the user sees them join. */
export function onEvent(threadId: string, saying: AgentEvent) {
  const event = huddleEventOf(saying);
  if (event?.type === 'huddle_marker' && event.at === 'start') {
    openTab(threadId, { kind: EXPERTS_TAB });
    setPane(threadId, true);
  }
}

/** While a huddle runs, stopping the chat pauses the members too. Without one, it stops the experts answering a follow-up. */
export function onStop(threadId: string) {
  const current = huddleOf(threadId);
  if (current?.status === 'running') {
    void huddleClient.stop(threadId);
  } else if (!current && replyingOf(threadId).length) {
    void huddleClient.stopFollowUp(threadId);
  }
}

/** The experts answering a follow-up, which the message box can stop. A huddle has its own controls. */
export function awaitedExperts(threadId: string | null) {
  const [first, ...others] = replyingOf(threadId);
  if (!threadId || huddleOf(threadId) || !first) {
    return null;
  }

  return {
    stopLabel: others.length ? copy.huddle.replying.stopMany(others.length + 1) : copy.huddle.trace.stopNamed(first),
    stop: () => void huddleClient.stopFollowUp(threadId)
  };
}
