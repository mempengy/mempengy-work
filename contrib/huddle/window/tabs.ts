import { ScrollText, Users } from 'lucide-preact';
import { personaName } from '@/state';
import { stateOf } from '@/agent';
import type { FeatureTab } from '@/contrib-host/types';
import { EXPERT_TAB, EXPERTS_TAB, FACILITATOR_TAB } from './tab-kinds';
import { findMemberById, findMemberName } from './members';
import { copy } from '../../../src/themes/active';

/** The right-pane tabs a huddle adds: the list of experts, the facilitator's work log, and an expert's. */
export const huddleTabs: FeatureTab[] = [
  {
    kind: EXPERTS_TAB,
    meta: () => ({ icon: Users, fallback: copy.pane.tabs.experts }),
    label: () => copy.pane.tabs.experts,
    busy: () => false,
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.ExpertsTab }))
  },
  {
    kind: FACILITATOR_TAB,
    meta: () => ({ icon: ScrollText, fallback: copy.huddle.moderator }),
    label: () => copy.huddle.personaWorkLog(personaName()),
    busy: (_, run) => stateOf(run.threadId).status === 'running',
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.FacilitatorTab }))
  },
  {
    kind: EXPERT_TAB,
    meta: () => ({ icon: ScrollText, fallback: copy.huddle.workLog }),
    label: (tab) => {
      const name = tab.title ? undefined : findMemberName(tab.id ?? '');

      return tab.title ?? (name ? copy.huddle.workLogOf(name) : copy.huddle.workLog);
    },
    // Lit while the expert is working, like the facilitator's.
    busy: (tab) => findMemberById(tab.id ?? '')?.status === 'running' || stateOf(tab.id ?? '').status === 'running',
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.ExpertTab }))
  }
];
