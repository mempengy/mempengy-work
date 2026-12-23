import type { AgentEvent } from '../../../shared/events';
import type { HuddleInfo } from '../../../shared/ipc';
import { copy } from '../../../themes/active';
import { api } from '../api';
import { setPane } from '../layout';
import { activeId, refreshThreads } from '../state';
import { openTab } from '../tabs';
import { loadMemberNames } from './api';
import { huddle, replying } from './state';

/** The roster changed. */
function onHuddleState(threadId: string, huddleState: HuddleInfo | null) {
  if (activeId.value !== threadId) {
    return;
  } // another chat is open: its roster is loaded when it opens

  huddle.value = huddleState;
  void refreshThreads(); // starting a huddle turns huddle mode off
  void loadMemberNames(threadId);
}

export function onMoment(threadId: string, ev: AgentEvent) {
  if (ev.type === 'huddle_state') {
    onHuddleState(threadId, ev.huddle);
  } else if (ev.type === 'huddle_replying' && activeId.value === threadId) {
    replying.value = ev.names;
  }
}

/** A huddle just started: its experts open in the right pane, so the user sees them join. */
export function onEvent(threadId: string, ev: AgentEvent) {
  if (ev.type === 'huddle_marker' && ev.at === 'start') {
    openTab(threadId, { kind: 'experts' });
    setPane(threadId, true);
  }
}

/** While a huddle runs, stopping the chat pauses the members too. Without one, it stops the experts answering a follow-up. */
export function onStop(threadId: string) {
  if (huddle.value?.status === 'running') {
    void api.huddle.stop(threadId);
  } else if (!huddle.value && replying.value.length) {
    void api.huddle.stopFollowUp(threadId);
  }
}

/** The experts answering a follow-up, which the message box can stop. A huddle has its own controls. */
export function awaitedExperts() {
  const threadId = activeId.value;
  const [first, ...others] = replying.value;
  if (!threadId || huddle.value || !first) {
    return null;
  }

  return {
    stopLabel: others.length ? copy.huddle.replying.stopMany(others.length + 1) : copy.huddle.trace.stopNamed(first),
    stop: () => void api.huddle.stopFollowUp(threadId)
  };
}
