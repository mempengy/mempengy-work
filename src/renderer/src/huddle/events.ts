import type { AgentEvent } from '../../../shared/events';
import type { HuddleInfo } from '../../../shared/ipc';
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

/** While a huddle runs, stopping the chat pauses the members too. */
export function onStop(threadId: string) {
  if (huddle.value?.status === 'running') {
    void api.huddle.stop(threadId);
  }
}
