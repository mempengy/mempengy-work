import { ScrollText, Users } from 'lucide-preact';
import { personaName } from '@/state';
import { stateOf } from '@/agent';
import type { TabInfoSlice } from '@/components/rightpane/tab-def';
import { huddle, memberNames } from './state';
import { copy } from '../../../themes/active';

/** The right-pane tabs a huddle adds: the facilitator's work log, an expert's, and the list of experts. */
export const huddleTabInfo: TabInfoSlice<'facilitatorLog' | 'expertLog' | 'experts'> = {
  facilitatorLog: {
    meta: () => ({ icon: ScrollText, fallback: copy.huddle.moderator }),
    label: () => copy.huddle.personaWorkLog(personaName()),
    busy: (_, run) => stateOf(run.threadId).status === 'running'
  },
  expertLog: {
    meta: () => ({ icon: ScrollText, fallback: copy.huddle.workLog }),
    label: (tab) => tab.title ?? (memberNames.value[tab.id] ? copy.huddle.workLogOf(memberNames.value[tab.id]) : copy.huddle.workLog),
    // Lit while the expert is working, like the facilitator's.
    busy: (tab) => huddle.value?.members.find((member) => member.threadId === tab.id)?.status === 'running' || stateOf(tab.id).status === 'running'
  },
  experts: { meta: () => ({ icon: Users, fallback: copy.pane.tabs.experts }), label: () => copy.pane.tabs.experts, busy: () => false }
};
