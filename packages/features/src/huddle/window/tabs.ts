import { ScrollText, Users } from 'lucide-react';
import { type FeatureTab, focusedNewChat, personaName, stateOf } from '@mempengy/feature-api/renderer';
import { EXPERT_TAB, EXPERTS_TAB, FACILITATOR_TAB } from './tab-kinds';
import { findMemberById, findMemberName } from './members';
import { hasHuddleMode } from './mode';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

/** The right-pane tabs a huddle adds: the list of experts, the facilitator's work log, and an expert's. */
export const huddleTabs: FeatureTab[] = [
  {
    kind: EXPERTS_TAB,
    meta: () => ({ icon: Users, fallback: huddleCopy.paneTab }),
    label: () => huddleCopy.paneTab,
    busy: () => false,
    inMenu: (thread, mode) => hasHuddleMode(thread?.mode ?? mode ?? focusedNewChat().mode),
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.ExpertsTab }))
  },
  {
    kind: FACILITATOR_TAB,
    meta: () => ({ icon: ScrollText, fallback: huddleCopy.moderator }),
    label: () => huddleCopy.personaWorkLog(personaName()),
    busy: (_, run) => stateOf(run.threadId).status === 'running',
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.FacilitatorTab }))
  },
  {
    kind: EXPERT_TAB,
    meta: () => ({ icon: ScrollText, fallback: huddleCopy.workLog }),
    label: (tab) => {
      const name = tab.title ? undefined : findMemberName(tab.id ?? '');

      return tab.title ?? (name ? huddleCopy.workLogOf(name) : huddleCopy.workLog);
    },
    // Lit while the expert is working, like the facilitator's.
    busy: (tab) => findMemberById(tab.id ?? '')?.status === 'running' || stateOf(tab.id ?? '').status === 'running',
    load: () => import('./tab-bodies').then((bodies) => ({ default: bodies.ExpertTab }))
  }
];
